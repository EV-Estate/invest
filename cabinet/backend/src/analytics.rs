//! What the BFF reads from the analytics service: which buildings a fund holds, in what
//! shares, and what the buildings are called. Its public routes are a frozen contract; only
//! the fields named here are read, so a new one there changes nothing here.
//!
//! The answers multiply money, so one that breaks the contract is refused whole.

use std::{
	collections::HashMap,
	sync::{Arc, Mutex, PoisonError},
	time::{Duration, Instant},
};

use axum::http::Uri;
use color_eyre::eyre::{Context, Report, bail, ensure, eyre};
use invest_domain::{balance::ServiceId, error::DomainError, money::Usdt};
use serde::Deserialize;
use tokio::{
	io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
	net::TcpStream,
	time::timeout,
};

/// How long an answer is served from memory: the `max-age` analytics itself states.
const ANSWER_TTL: Duration = Duration::from_secs(300);
/// How long a failure is remembered, so an outage costs analytics one request per answer in
/// this window and a page no more than one [`CALL_TIMEOUT`].
const FAILURE_TTL: Duration = Duration::from_secs(15);
/// The whole of one call. Two of them and invest-core's 10 s fit in the router's deadline.
const CALL_TIMEOUT: Duration = Duration::from_secs(2);
/// Funds remembered at once. A fund is asked about only for a caller who holds it, so the
/// catalog is the real bound; this one holds whatever the catalog becomes.
const MAX_FUNDS: usize = 64;
/// The buildings with their texts and images are tens of kilobytes.
const MAX_ANSWER_BYTES: u64 = 1 << 20;
/// The status line and the headers together.
const MAX_HEAD_BYTES: u64 = 16 << 10;
/// A chunk's size line, with whatever extension a proxy puts after the size.
const MAX_CHUNK_LINE_BYTES: u64 = 1 << 10;
/// A weight's unit: the contract states four decimal places.
const WHOLE_FUND: u32 = 10_000;

/// Analytics is down, not configured, or answered against the contract. The cause is logged
/// where it happened.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
#[error("analytics is unavailable")]
pub struct Unavailable;

/// One building's part of a holding.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Exposure {
	pub building_slug: String,
	pub name: String,
	pub weight: String,
	pub value: Usdt,
	pub as_of: String,
}

pub struct Analytics {
	/// `host:port`; `None` when no analytics is configured.
	authority: Option<String>,
	names: Cached<HashMap<String, String>>,
	funds: Mutex<HashMap<ServiceId, Arc<Cached<Vec<Allocation>>>>>,
	answer_ttl: Duration,
	failure_ttl: Duration,
	call_timeout: Duration,
}
impl Analytics {
	/// `base_url` is an origin, `http://host[:port]`. Without one the BFF runs, and every
	/// exposure is [`Unavailable`]; said once, here, and not on every request.
	pub fn from_base_url(base_url: Option<&str>) -> color_eyre::Result<Self> {
		if base_url.is_none() {
			tracing::warn!("no ANALYTICS_BASE_URL: the property exposure of a fund is unavailable");
		}
		Ok(Self {
			authority: base_url.map(authority_of).transpose()?,
			names: Cached::default(),
			funds: Mutex::default(),
			answer_ttl: ANSWER_TTL,
			failure_ttl: FAILURE_TTL,
			call_timeout: CALL_TIMEOUT,
		})
	}

	/// The buildings behind `value` held in `service`. A holding of nothing asks analytics
	/// nothing. A building without a public name is left out: there is no page to send to.
	pub async fn exposure(&self, service: &ServiceId, value: Usdt) -> Result<Vec<Exposure>, Unavailable> {
		if value.is_zero() {
			return Ok(Vec::new());
		}
		// Said at boot; an attempt here would say it again.
		if self.authority.is_none() {
			return Err(Unavailable);
		}
		let allocations = self.allocations(service).await?;
		if allocations.is_empty() {
			return Ok(Vec::new());
		}
		let names = self.names().await?;
		let mut items = Vec::with_capacity(allocations.len());
		for allocation in allocations.iter() {
			let Some(name) = names.get(&allocation.building_slug) else {
				tracing::warn!(%service, building = %allocation.building_slug, "a fund holds a building analytics does not list; it is left out");
				continue;
			};
			let value = part_of(value, allocation.parts).map_err(|err| {
				tracing::error!(%service, error = %err, "a building's part of a holding cannot be computed");
				Unavailable
			})?;
			items.push(Exposure {
				building_slug: allocation.building_slug.clone(),
				name: name.clone(),
				weight: allocation.weight.clone(),
				value,
				as_of: allocation.as_of.clone(),
			});
		}
		Ok(items)
	}

	async fn allocations(&self, service: &ServiceId) -> Result<Arc<Vec<Allocation>>, Unavailable> {
		let fund = {
			let mut funds = self.funds.lock().unwrap_or_else(PoisonError::into_inner);
			if funds.len() >= MAX_FUNDS && !funds.contains_key(service) {
				funds.clear();
			}
			funds.entry(service.clone()).or_default().clone()
		};
		let fetch = async { parse_allocations(service, &self.get(&format!("/api/analytics/public/allocations/{service}")).await?) };
		fund.get(fetch, self.answer_ttl, self.failure_ttl).await
	}

	async fn names(&self) -> Result<Arc<HashMap<String, String>>, Unavailable> {
		let fetch = async { parse_names(&self.get("/api/analytics/public/buildings").await?) };
		self.names.get(fetch, self.answer_ttl, self.failure_ttl).await
	}

	async fn get(&self, path: &str) -> Result<Vec<u8>, Report> {
		let authority = self.authority.as_deref().ok_or_else(|| eyre!("no ANALYTICS_BASE_URL"))?;
		timeout(self.call_timeout, http_get(authority, path))
			.await
			.wrap_err_with(|| format!("GET {path} took over {:?}", self.call_timeout))?
			.wrap_err_with(|| format!("GET {path}"))
	}
}

/// One answer of analytics, or the memory of its failure. The lock is held across the fetch, so
/// the callers who come meanwhile wait for the one request instead of sending their own.
struct Cached<T>(tokio::sync::Mutex<Option<Remembered<T>>>);
impl<T> Cached<T> {
	async fn get(&self, fetch: impl Future<Output = Result<T, Report>>, answer_ttl: Duration, failure_ttl: Duration) -> Result<Arc<T>, Unavailable> {
		let mut slot = self.0.lock().await;
		if let Some(remembered) = slot.as_ref().filter(|r| Instant::now() < r.until) {
			return remembered.answer.clone();
		}
		let (answer, ttl) = match fetch.await {
			Ok(answer) => (Ok(Arc::new(answer)), answer_ttl),
			Err(err) => {
				tracing::warn!(error = format!("{err:#}"), "analytics did not answer as agreed");
				(Err(Unavailable), failure_ttl)
			}
		};
		*slot = Some(Remembered {
			until: Instant::now() + ttl,
			answer: answer.clone(),
		});
		answer
	}
}
impl<T> Default for Cached<T> {
	fn default() -> Self {
		Self(tokio::sync::Mutex::new(None))
	}
}

struct Remembered<T> {
	until: Instant,
	answer: Result<Arc<T>, Unavailable>,
}

#[derive(Debug, Eq, PartialEq)]
struct Allocation {
	building_slug: String,
	/// As analytics wrote it: [`parse_weight`] admits one spelling only.
	weight: String,
	/// The same weight in ten-thousandths of the fund.
	parts: u32,
	as_of: String,
}

#[derive(Deserialize)]
struct AllocationsBody {
	service: String,
	allocations: Vec<AllocationBody>,
}

#[derive(Deserialize)]
struct AllocationBody {
	building_slug: String,
	weight: String,
	as_of: String,
}

#[derive(Deserialize)]
struct BuildingsBody {
	buildings: Vec<BuildingBody>,
}

#[derive(Deserialize)]
struct BuildingBody {
	slug: String,
	name: String,
}

/// `floor(value × parts / 10 000)` in base units of 10^-18 USDT: the parts of a holding never
/// add up to more than the holding.
fn part_of(value: Usdt, parts: u32) -> Result<Usdt, DomainError> {
	value.scale(u128::from(parts), u128::from(WHOLE_FUND))
}

fn parse_allocations(service: &ServiceId, body: &[u8]) -> Result<Vec<Allocation>, Report> {
	let body: AllocationsBody = serde_json::from_slice(body).wrap_err("the allocations are not in the agreed shape")?;
	ensure!(body.service == service.as_str(), "asked about {service}, answered about {:?}", body.service);
	let mut left = WHOLE_FUND;
	let mut allocations = Vec::with_capacity(body.allocations.len());
	for AllocationBody { building_slug, weight, as_of } in body.allocations {
		let parts = parse_weight(&weight).wrap_err_with(|| format!("the weight of {building_slug:?}"))?;
		left = left.checked_sub(parts).ok_or_else(|| eyre!("the weights of {service} add up to more than the fund"))?;
		ensure!(is_date(&as_of), "the date of {building_slug:?} is {as_of:?}");
		allocations.push(Allocation {
			building_slug,
			weight,
			parts,
			as_of,
		});
	}
	Ok(allocations)
}

fn parse_names(body: &[u8]) -> Result<HashMap<String, String>, Report> {
	let body: BuildingsBody = serde_json::from_slice(body).wrap_err("the buildings are not in the agreed shape")?;
	Ok(body.buildings.into_iter().map(|b| (b.slug, b.name)).collect())
}

/// `0.2500` → 2500. The contract's four places and nothing else: a weight written another way
/// comes from something that is not the analytics this was agreed with.
fn parse_weight(raw: &str) -> Result<u32, Report> {
	let whole = match raw.split_once('.') {
		Some(("0", _)) => 0,
		Some(("1", _)) => WHOLE_FUND,
		_ => bail!("{raw:?} is not a fraction of a fund"),
	};
	let places = &raw[2..];
	ensure!(places.len() == 4 && places.bytes().all(|b| b.is_ascii_digit()), "{raw:?} does not have four decimal places");
	let parts = whole + places.parse::<u32>()?;
	ensure!(parts <= WHOLE_FUND, "{raw:?} is more than the whole fund");
	Ok(parts)
}

/// Whether `raw` has the form `2026-12-24`.
fn is_date(raw: &str) -> bool {
	raw.len() == 10 && raw.bytes().enumerate().all(|(i, b)| if matches!(i, 4 | 7) { b == b'-' } else { b.is_ascii_digit() })
}

fn authority_of(base_url: &str) -> color_eyre::Result<String> {
	let uri: Uri = base_url.parse().wrap_err_with(|| format!("{base_url:?} is not a URL"))?;
	ensure!(uri.scheme_str() == Some("http"), "{base_url:?}: only plain http is spoken, inside the cluster");
	ensure!(uri.path() == "/" && uri.query().is_none(), "{base_url:?} must be an origin, without a path");
	let authority = uri.authority().ok_or_else(|| eyre!("{base_url:?} names no host"))?;
	ensure!(!authority.as_str().contains('@'), "an analytics URL carries no credentials");
	Ok(format!("{}:{}", authority.host(), authority.port_u16().unwrap_or(80)))
}

/// How the end of a body is told (RFC 9112 §6.3).
enum Framing {
	Length(u64),
	Chunked,
	/// Neither header: the body ends with the connection.
	UntilClose,
}

/// A GET over a connection of its own, HTTP/1.1. The workspace declares no HTTP client, and two
/// cached reads of a plain-http service do not earn one. The body is read by its framing, not
/// up to the end of the connection: a proxy may keep that open in spite of `Connection: close`.
/// A redirect is an answer other than 200, so it is refused like the rest.
async fn http_get(authority: &str, path: &str) -> Result<Vec<u8>, Report> {
	let mut stream = TcpStream::connect(authority).await.wrap_err("connect")?;
	let request = format!("GET {path} HTTP/1.1\r\nHost: {authority}\r\nUser-Agent: invest-cabinet-backend\r\nAccept: application/json\r\nConnection: close\r\n\r\n");
	stream.write_all(request.as_bytes()).await.wrap_err("send")?;
	let mut head = BufReader::new(stream).take(MAX_HEAD_BYTES);
	let status_line = read_line(&mut head).await.wrap_err("read the status")?;
	let status = status_line.strip_prefix("HTTP/1.").and_then(|rest| rest.split(' ').nth(1));
	ensure!(status == Some("200"), "answered {status_line:?}");
	let framing = read_framing(&mut head).await.wrap_err("read the headers")?;
	read_body(&mut head.into_inner(), framing).await.wrap_err("read the body")
}

/// Reads the headers through the empty line after them.
async fn read_framing(head: &mut (impl AsyncBufRead + Unpin)) -> Result<Framing, Report> {
	let (mut length, mut chunked) = (None, false);
	let mut line = read_line(head).await?;
	while !line.is_empty() {
		let (name, value) = line.split_once(':').ok_or_else(|| eyre!("{line:?} is not a header"))?;
		let value = value.trim();
		if name.eq_ignore_ascii_case("transfer-encoding") {
			ensure!(!chunked && value.eq_ignore_ascii_case("chunked"), "the transfer encoding {value:?} was not asked for");
			chunked = true;
		} else if name.eq_ignore_ascii_case("content-length") {
			ensure!(length.is_none() && value.bytes().all(|b| b.is_ascii_digit()), "the content length {value:?}");
			length = Some(value.parse().wrap_err_with(|| format!("the content length {value:?}"))?);
		}
		line = read_line(head).await?;
	}
	match (length, chunked) {
		(Some(_), true) => bail!("both a length and chunks: two servers on the way may read it differently"),
		(Some(length), false) => Ok(Framing::Length(length)),
		(None, true) => Ok(Framing::Chunked),
		(None, false) => Ok(Framing::UntilClose),
	}
}

async fn read_body(reader: &mut (impl AsyncBufRead + Unpin), framing: Framing) -> Result<Vec<u8>, Report> {
	let mut body = Vec::new();
	match framing {
		Framing::Length(length) => read_part(reader, length, &mut body).await?,
		Framing::Chunked => {
			let mut size = read_chunk_size(reader).await?;
			while size > 0 {
				read_part(reader, size, &mut body).await?;
				ensure!(read_line(&mut (&mut *reader).take(2)).await?.is_empty(), "a chunk longer than it says");
				size = read_chunk_size(reader).await?;
			}
		}
		Framing::UntilClose => {
			reader.take(MAX_ANSWER_BYTES + 1).read_to_end(&mut body).await?;
			ensure!(body.len() as u64 <= MAX_ANSWER_BYTES, "over {MAX_ANSWER_BYTES} bytes");
		}
	}
	Ok(body)
}

/// Appends exactly `size` bytes, checked against the limit before any is awaited.
async fn read_part(reader: &mut (impl AsyncBufRead + Unpin), size: u64, body: &mut Vec<u8>) -> Result<(), Report> {
	let start = body.len();
	ensure!(size <= MAX_ANSWER_BYTES - start as u64, "over {MAX_ANSWER_BYTES} bytes");
	body.resize(start + usize::try_from(size)?, 0);
	reader.read_exact(&mut body[start..]).await?;
	Ok(())
}

async fn read_chunk_size(reader: &mut (impl AsyncBufRead + Unpin)) -> Result<u64, Report> {
	let line = read_line(&mut reader.take(MAX_CHUNK_LINE_BYTES)).await?;
	let size = line.split(';').next().unwrap_or_default().trim_end();
	// `from_str_radix` would take a sign.
	ensure!(size.bytes().all(|b| b.is_ascii_hexdigit()), "{line:?} is not a chunk size");
	u64::from_str_radix(size, 16).wrap_err_with(|| format!("{line:?} is not a chunk size"))
}

/// A line without its CRLF. One cut short, by the peer or by the caller's limit, is an error.
async fn read_line(reader: &mut (impl AsyncBufRead + Unpin)) -> Result<String, Report> {
	let mut line = Vec::new();
	reader.read_until(b'\n', &mut line).await?;
	let line = line.strip_suffix(b"\r\n").ok_or_else(|| eyre!("a line is cut short or too long"))?;
	Ok(String::from_utf8_lossy(line).into_owned())
}

#[cfg(test)]
mod tests {
	use std::sync::{
		Arc, Mutex,
		atomic::{AtomicUsize, Ordering},
	};

	use axum::{Json, Router, routing::get};
	use serde_json::json;
	use tokio::net::TcpListener;

	use super::*;
	use crate::routes::test_support::serve_http;

	fn usdt(raw: &str) -> Usdt {
		Usdt::parse_decimal(raw).unwrap()
	}

	fn service(raw: &str) -> ServiceId {
		ServiceId::parse(raw).unwrap()
	}

	fn part(value: &str, weight: &str) -> String {
		part_of(usdt(value), parse_weight(weight).unwrap()).unwrap().to_decimal_string()
	}

	fn allocations(weights: &[&str]) -> Result<Vec<Allocation>, Report> {
		let rows: Vec<_> = weights
			.iter()
			.enumerate()
			.map(|(i, weight)| json!({ "building_slug": format!("b{i}"), "weight": weight, "as_of": "2026-12-24" }))
			.collect();
		parse_allocations(&service("fund"), json!({ "service": "fund", "allocations": rows }).to_string().as_bytes())
	}

	#[test]
	fn a_part_is_exact_to_eighteen_places_and_rounds_down() {
		for (value, weight, expected) in [
			("1281.25", "0.2500", "320.3125"),
			("100", "1.0000", "100"),
			("100", "0.0000", "0"),
			// 0.3333 of 1 base unit, of 3, and of 10^18 + 1.
			("0.000000000000000001", "0.3333", "0"),
			("0.000000000000000003", "0.9999", "0.000000000000000002"),
			("1.000000000000000001", "0.3333", "0.3333"),
			("0.123456789012345678", "0.0001", "0.000012345678901234"),
			// A binary float loses the last places of this one.
			("9007199254740993.000000000000000001", "0.5000", "4503599627370496.5"),
		] {
			assert_eq!(part(value, weight), expected, "{value} × {weight}");
		}
	}

	#[test]
	fn the_largest_amount_does_not_overflow() {
		let most = Usdt::from_base_units(u128::MAX);
		assert_eq!(part_of(most, WHOLE_FUND).unwrap(), most);
		assert_eq!(part_of(most, 5_000).unwrap(), Usdt::from_base_units(u128::MAX >> 1));
	}

	#[test]
	fn the_parts_never_add_up_to_more_than_the_holding() {
		let value = usdt("99.999999999999999999");
		let sum = ["0.3333", "0.3333", "0.3334"]
			.iter()
			.fold(Usdt::ZERO, |sum, w| sum.checked_add(part_of(value, parse_weight(w).unwrap()).unwrap()).unwrap());
		assert!(sum <= value, "{sum}");
	}

	#[test]
	fn a_weight_is_a_fraction_with_four_places() {
		for (raw, parts) in [("0.0000", 0), ("0.0001", 1), ("0.2500", 2_500), ("0.9999", 9_999), ("1.0000", 10_000)] {
			assert_eq!(parse_weight(raw).unwrap(), parts, "{raw}");
		}
		for raw in [
			"", ".", "0", "1", "0.", "0.25", "0.25000", ".2500", "-0.2500", "+0.2500", "0.-250", "0.+250", "00.2500", "1.0001", "2.0000", "25", "0,2500", "0.25e0", " 0.2500", "0.2500 ",
			"0.2.00", "NaN", "1é.250", "0.é00",
		] {
			assert!(parse_weight(raw).is_err(), "{raw:?}");
		}
	}

	#[test]
	fn weights_over_the_whole_fund_refuse_the_answer() {
		assert_eq!(allocations(&["0.5000", "0.5000"]).unwrap().len(), 2);
		assert_eq!(allocations(&[]).unwrap(), []);
		assert!(allocations(&["0.5000", "0.5001"]).is_err());
		assert!(allocations(&["1.0000", "1.0000", "1.0000"]).is_err());
		assert!(allocations(&["0.5000", "-0.1000"]).is_err(), "one bad weight refuses the good one too");
	}

	#[test]
	fn an_answer_off_the_contract_is_refused() {
		let row = json!({ "building_slug": "tms", "weight": "0.2500", "as_of": "2026-12-24" });
		let parse = |body: serde_json::Value| parse_allocations(&service("fund"), body.to_string().as_bytes());
		assert!(
			parse(json!({ "service": "fund", "allocations": [row], "new_field": 1 })).is_ok(),
			"a field we do not know is not ours to judge"
		);
		for body in [
			json!({ "service": "other", "allocations": [row] }),
			json!({ "service": "fund" }),
			json!({ "service": "fund", "allocations": null }),
			json!({ "service": "fund", "allocations": [{ "building_slug": "tms", "weight": 0.25, "as_of": "2026-12-24" }] }),
			json!({ "service": "fund", "allocations": [{ "building_slug": "tms", "weight": "0.2500" }] }),
			json!({ "service": "fund", "allocations": [{ "building_slug": "tms", "weight": "0.2500", "as_of": "yesterday" }] }),
			json!([]),
		] {
			assert!(parse(body.clone()).is_err(), "{body}");
		}
		assert!(parse_names(br#"{"buildings":[{"slug":"tms"}]}"#).is_err());
		assert!(parse_names(b"<html>").is_err());
	}

	#[test]
	fn the_base_url_is_a_plain_http_origin() {
		for (raw, authority) in [
			("http://analytics.ns.svc.cluster.local:59079", "analytics.ns.svc.cluster.local:59079"),
			("http://127.0.0.1:59079/", "127.0.0.1:59079"),
			("http://analytics", "analytics:80"),
			("http://[::1]:59079", "[::1]:59079"),
		] {
			assert_eq!(authority_of(raw).unwrap(), authority);
		}
		for raw in [
			"https://analytics",
			"analytics:59079",
			"http://analytics/api",
			"http://analytics/?a=b",
			"http://user:pass@analytics",
			"not a url",
		] {
			assert!(Analytics::from_base_url(Some(raw)).is_err(), "{raw}");
		}
	}

	const PATH: &str = "/api/analytics/public/buildings";

	/// What a client allowed `limit` makes of `parts`, sent `pause` apart by a server that takes one
	/// connection and never closes it, and the request that server read.
	async fn answered(parts: &[&[u8]], pause: Duration, limit: Duration) -> (Result<Vec<u8>, Report>, String) {
		let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
		let mut analytics = Analytics::from_base_url(Some(&format!("http://{}", listener.local_addr().unwrap()))).unwrap();
		analytics.call_timeout = limit;
		let mut request = Vec::new();
		let serve = async {
			let (mut stream, _) = listener.accept().await.unwrap();
			while !request.ends_with(b"\r\n\r\n") {
				request.push(stream.read_u8().await.unwrap());
			}
			for part in parts {
				// The client may have refused the answer already and hung up.
				if stream.write_all(part).await.is_err() {
					break;
				}
				tokio::time::sleep(pause).await;
			}
			std::future::pending::<()>().await;
		};
		let answer = tokio::select! {
			answer = analytics.get(PATH) => answer,
			() = serve => unreachable!("the server never ends"),
		};
		(answer, String::from_utf8(request).unwrap())
	}

	/// [`answered`] at once and whole, with the production limit.
	async fn answer(raw: &str) -> Result<Vec<u8>, Report> {
		answered(&[raw.as_bytes()], Duration::ZERO, CALL_TIMEOUT).await.0
	}

	async fn refusal(raw: &str) -> String {
		format!("{:#}", answer(raw).await.expect_err(&raw[..raw.len().min(120)]))
	}

	#[tokio::test]
	async fn the_request_is_http_1_1_with_its_headers() {
		let (_, request) = answered(&[b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"], Duration::ZERO, CALL_TIMEOUT).await;
		let mut lines = request.lines();
		assert_eq!(lines.next(), Some(format!("GET {PATH} HTTP/1.1").as_str()));
		let headers: Vec<_> = lines.collect();
		assert!(headers[0].starts_with("Host: 127.0.0.1:"), "{headers:?}");
		for header in ["User-Agent: invest-cabinet-backend", "Accept: application/json", "Connection: close"] {
			assert!(headers.contains(&header), "{header}");
		}
	}

	/// The server keeps the connection open: the length ends the body, not the close.
	#[tokio::test]
	async fn an_answer_with_a_content_length_is_read() {
		assert_eq!(answer("HTTP/1.1 200 OK\r\ncontent-length:  2 \r\n\r\n{}").await.unwrap(), b"{}");
		assert_eq!(answer("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}more").await.unwrap(), b"{}");
		for length in ["", "+2", "-1", "two", "2, 2", "99999999999999999999999"] {
			let why = refusal(&format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n{{}}")).await;
			assert!(why.contains("content length"), "{length:?}: {why}");
		}
		assert!(refusal("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Length: 3\r\n\r\n{}").await.contains("content length"));
	}

	#[tokio::test]
	async fn a_chunked_answer_is_read() {
		let head = "HTTP/1.1 200 OK\r\ntransfer-encoding: Chunked\r\n\r\n";
		assert_eq!(
			answer(&format!("{head}A;note=1\r\n0123456789\r\n2\r\nab\r\n0\r\nX-Trailer: 1\r\n\r\n")).await.unwrap(),
			b"0123456789ab"
		);
		// Cut anywhere, inside a size line and inside a chunk alike.
		let raw = format!("{head}3\r\nabc\r\n3\r\ndef\r\n0\r\n\r\n");
		let bytes: Vec<&[u8]> = raw.as_bytes().chunks(1).collect();
		assert_eq!(answered(&bytes, Duration::ZERO, CALL_TIMEOUT).await.0.unwrap(), b"abcdef");
		for chunks in ["zz\r\n", "+2\r\n{}\r\n0\r\n\r\n", "\r\n", "1\r\n{}\r\n0\r\n\r\n", "fffffffffffffffff\r\n"] {
			refusal(&format!("{head}{chunks}")).await;
		}
		let both = refusal("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n").await;
		assert!(both.contains("both a length and chunks"), "{both}");
		assert!(refusal("HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip, chunked\r\n\r\n").await.contains("transfer encoding"));
	}

	/// The same from the server analytics itself runs on: a body of unknown length is chunked.
	#[tokio::test]
	async fn a_streamed_answer_of_a_real_server_is_read() {
		let parts = ["{\"buildings\":", "[]}"].map(Ok::<_, std::convert::Infallible>);
		let handler = async move || axum::body::Body::from_stream(tokio_stream::iter(parts));
		let addr = serve_http(Router::new().route(PATH, get(handler))).await;
		let analytics = Analytics::from_base_url(Some(&format!("http://{addr}"))).unwrap();
		assert_eq!(analytics.get(PATH).await.unwrap(), b"{\"buildings\":[]}");
	}

	#[tokio::test]
	async fn an_oversized_answer_is_refused() {
		let over = MAX_ANSWER_BYTES + 1;
		let half = "x".repeat(1 << 19);
		for raw in [
			format!("HTTP/1.1 200 OK\r\nContent-Length: {over}\r\n\r\n"),
			format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{over:x}\r\n"),
			format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n80000\r\n{half}\r\n80000\r\n{half}\r\n1\r\n"),
			format!("HTTP/1.1 200 OK\r\n\r\n{half}{half}x"),
		] {
			let why = refusal(&raw).await;
			assert!(why.contains("over 1048576 bytes"), "{why}");
		}
		let whole = format!("HTTP/1.1 200 OK\r\nContent-Length: {MAX_ANSWER_BYTES}\r\n\r\n{half}{half}");
		assert_eq!(answer(&whole).await.unwrap().len() as u64, MAX_ANSWER_BYTES, "the limit itself is allowed");
	}

	#[tokio::test]
	async fn an_oversized_head_is_refused() {
		let long = "x".repeat(usize::try_from(MAX_HEAD_BYTES).unwrap());
		for raw in [
			format!("HTTP/1.1 200 OK\r\nX-Long: {long}\r\nContent-Length: 2\r\n\r\n{{}}"),
			format!("HTTP/1.1 200 OK\r\n{}Content-Length: 2\r\n\r\n{{}}", "X-Many: 1\r\n".repeat(2_000)),
			long.clone(),
			format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1;{long}"),
		] {
			let why = refusal(&raw).await;
			assert!(why.contains("cut short or too long"), "{why}");
		}
	}

	/// The limit is on the whole call: a server that sends a little all the time is slow too.
	#[tokio::test]
	async fn a_slow_answer_is_given_up_on() {
		let (pause, limit) = (Duration::from_millis(40), Duration::from_millis(200));
		let head: &[u8] = b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n";
		let dripped: Vec<&[u8]> = [head].into_iter().chain(std::iter::repeat_n(b"x".as_slice(), 100)).collect();
		for parts in [dripped.as_slice(), &[head], &[b"HTTP/1.1 200 OK\r\n"], &[]] {
			let started = Instant::now();
			let why = format!("{:#}", answered(parts, pause, limit).await.0.unwrap_err());
			assert!(why.contains("took over"), "{why}");
			assert!(started.elapsed() < Duration::from_secs(1), "{:?}", started.elapsed());
		}
	}

	#[tokio::test]
	async fn a_redirect_is_not_followed() {
		let target = Fake::default();
		let there = target.serve().await.authority.unwrap();
		for status in ["301 Moved Permanently", "302 Found", "307 Temporary Redirect", "308 Permanent Redirect"] {
			let why = refusal(&format!(
				"HTTP/1.1 {status}\r\nLocation: http://{there}/api/analytics/public/allocations/fund\r\nContent-Length: 0\r\n\r\n"
			))
			.await;
			assert!(why.contains(status), "{why}");
		}
		assert_eq!(target.calls(), 0);
	}

	#[tokio::test]
	async fn any_status_but_200_is_a_failure() {
		for status in [
			"100 Continue",
			"201 Created",
			"204 No Content",
			"206 Partial Content",
			"304 Not Modified",
			"404 Not Found",
			"426 Upgrade Required",
			"503 Service Unavailable",
		] {
			let why = refusal(&format!("HTTP/1.1 {status}\r\nContent-Length: 2\r\n\r\n{{}}")).await;
			assert!(why.contains(status), "{why}");
		}
	}

	#[tokio::test]
	async fn garbage_is_refused() {
		for raw in [
			"SSH-2.0-OpenSSH_9.9\r\n",
			"\r\n\r\n",
			"HTTP/2 200\r\n\r\n",
			"HTTP/1.1\r\n\r\n",
			"HTTP/1.1 2000 OK\r\n\r\n",
			"HTTP/1.1 200 OK\nContent-Length: 2\n\n{}\r\n",
			"HTTP/1.1 200 OK\r\nno colon\r\n\r\n{}",
		] {
			let why = refusal(raw).await;
			assert!(!why.contains("took over"), "refused as soon as it is read: {raw:?}: {why}");
		}
	}

	/// A peer that hangs up: before the promised end it is a failure, and without a promise it is
	/// the end.
	#[tokio::test]
	async fn a_closed_connection_ends_only_an_unframed_body() {
		let hung_up = async |raw: &str| {
			let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
			let authority = listener.local_addr().unwrap().to_string();
			let serve = async {
				let (mut stream, _) = listener.accept().await.unwrap();
				let mut request = Vec::new();
				while !request.ends_with(b"\r\n\r\n") {
					request.push(stream.read_u8().await.unwrap());
				}
				stream.write_all(raw.as_bytes()).await.unwrap();
			};
			tokio::join!(http_get(&authority, PATH), serve).0
		};
		assert_eq!(hung_up("HTTP/1.1 200 OK\r\n\r\n{}").await.unwrap(), b"{}");
		for raw in [
			"",
			"HTTP/1.1 200 OK\r\nContent-Le",
			"HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\n{}",
			"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n",
			"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{}",
		] {
			assert!(hung_up(raw).await.is_err(), "{raw:?}");
		}
	}

	/// An analytics that counts what it is asked and fails while `failing` is above zero.
	#[derive(Clone, Default)]
	struct Fake {
		calls: Arc<AtomicUsize>,
		failing: Arc<AtomicUsize>,
	}
	impl Fake {
		async fn serve(&self) -> Analytics {
			let fake = self.clone();
			let allocations = async move |axum::extract::Path(service): axum::extract::Path<String>| {
				fake.calls.fetch_add(1, Ordering::SeqCst);
				// Long enough for concurrent callers to meet at the lock.
				tokio::time::sleep(Duration::from_millis(50)).await;
				if fake.failing.load(Ordering::SeqCst) > 0 {
					return Err(axum::http::StatusCode::INTERNAL_SERVER_ERROR);
				}
				Ok(Json(json!({ "service": service, "allocations": [] })))
			};
			let addr = serve_http(Router::new().route("/api/analytics/public/allocations/{service}", get(allocations))).await;
			Analytics::from_base_url(Some(&format!("http://{addr}"))).unwrap()
		}

		fn calls(&self) -> usize {
			self.calls.load(Ordering::SeqCst)
		}
	}

	#[tokio::test]
	async fn an_answer_is_asked_for_once_and_again_when_it_ages() {
		let fake = Fake::default();
		let mut analytics = fake.serve().await;
		let fund = service("fund");
		let (a, b, c) = tokio::join!(analytics.exposure(&fund, usdt("1")), analytics.exposure(&fund, usdt("2")), analytics.exposure(&fund, usdt("3")));
		assert_eq!((a, b, c), (Ok(vec![]), Ok(vec![]), Ok(vec![])));
		assert_eq!(fake.calls(), 1, "the callers of one moment share one request");
		assert_eq!(analytics.exposure(&service("other"), usdt("1")).await, Ok(vec![]));
		assert_eq!(fake.calls(), 2, "another fund is another answer");

		analytics.answer_ttl = Duration::ZERO;
		analytics.funds = Mutex::default();
		for _ in 0..2 {
			assert_eq!(analytics.exposure(&fund, usdt("1")).await, Ok(vec![]));
		}
		assert_eq!(fake.calls(), 4, "an aged answer is asked for again");
	}

	#[tokio::test]
	async fn a_failure_is_not_asked_about_again_at_once_and_does_not_last() {
		let fake = Fake::default();
		fake.failing.store(1, Ordering::SeqCst);
		let mut analytics = fake.serve().await;
		analytics.failure_ttl = Duration::from_millis(300);
		let fund = service("fund");
		for _ in 0..5 {
			assert_eq!(analytics.exposure(&fund, usdt("1")).await, Err(Unavailable));
		}
		assert_eq!(fake.calls(), 1, "an outage is not hammered");
		fake.failing.store(0, Ordering::SeqCst);
		tokio::time::sleep(Duration::from_millis(350)).await;
		assert_eq!(analytics.exposure(&fund, usdt("1")).await, Ok(vec![]), "a failure is forgotten long before an answer is");
	}

	/// It is logged once, at boot: a request never gets as far as the fetch that logs a failure.
	#[tokio::test]
	async fn without_a_url_nothing_is_tried() {
		let analytics = Analytics::from_base_url(None).unwrap();
		assert_eq!(analytics.exposure(&service("fund"), usdt("1")).await, Err(Unavailable));
		assert!(analytics.funds.lock().unwrap().is_empty());
		assert_eq!(analytics.exposure(&service("fund"), Usdt::ZERO).await, Ok(vec![]));
	}

	#[tokio::test]
	async fn the_funds_remembered_are_bounded() {
		let analytics = Analytics::from_base_url(Some("http://127.0.0.1:1")).unwrap();
		for i in 0..=MAX_FUNDS * 2 {
			assert_eq!(analytics.exposure(&service(&format!("fund-{i}")), usdt("1")).await, Err(Unavailable));
			assert!(analytics.funds.lock().unwrap().len() <= MAX_FUNDS);
		}
	}
}
