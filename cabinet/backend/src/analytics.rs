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
	sync::oneshot,
	task::JoinSet,
	time::timeout,
};
use tracing::Instrument;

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
/// Buildings in one fund. With [`MAX_NAME_BYTES`] it bounds the answer to the browser, which
/// repeats a name per row: the size of analytics' own answers does not.
const MAX_BUILDINGS: usize = 64;
const MAX_NAME_BYTES: usize = 200;
const MAX_SLUG_BYTES: usize = 64;
/// A refusal quotes what it refused, and that can be most of [`MAX_ANSWER_BYTES`].
const MAX_LOGGED_CHARS: usize = 512;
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
		let answer = self.get(&format!("/api/analytics/public/allocations/{service}"));
		let service = service.clone();
		let fetch = async move { parse_allocations(&service, &answer.await?) };
		fund.get(fetch, self.answer_ttl, self.failure_ttl).await
	}

	async fn names(&self) -> Result<Arc<HashMap<String, String>>, Unavailable> {
		let answer = self.get("/api/analytics/public/buildings");
		let fetch = async move { parse_names(&answer.await?) };
		self.names.get(fetch, self.answer_ttl, self.failure_ttl).await
	}

	/// Borrows nothing: the call outlives the request that needed it, see [`Cached`].
	fn get(&self, path: &str) -> impl Future<Output = Result<Vec<u8>, Report>> + Send + use<> {
		let (authority, path, limit) = (self.authority.clone(), path.to_owned(), self.call_timeout);
		async move {
			let authority = authority.ok_or_else(|| eyre!("no ANALYTICS_BASE_URL"))?;
			timeout(limit, http_get(&authority, &path))
				.await
				.wrap_err_with(|| format!("GET {path} took over {limit:?}"))?
				.wrap_err_with(|| format!("GET {path}"))
		}
	}
}

/// One answer of analytics, or the memory of its failure. The lock is held across the fetch, so
/// the callers who come meanwhile wait for the one request instead of sending their own. The
/// fetch is this cache's task and not its caller's: a browser that hangs up would otherwise drop
/// it unanswered, and each of those would cost the ones waiting another [`CALL_TIMEOUT`].
struct Cached<T> {
	slot: Arc<tokio::sync::Mutex<Option<Remembered<T>>>>,
	/// One at most: a fetch holds the slot, and the next begins only with it.
	fetches: Mutex<JoinSet<()>>,
}
impl<T: Send + Sync + 'static> Cached<T> {
	async fn get(&self, fetch: impl Future<Output = Result<T, Report>> + Send + 'static, answer_ttl: Duration, failure_ttl: Duration) -> Result<Arc<T>, Unavailable> {
		let mut slot = self.slot.clone().lock_owned().await;
		if let Some(remembered) = slot.as_ref().filter(|r| Instant::now() < r.until) {
			return remembered.answer.clone();
		}
		let (tell, told) = oneshot::channel();
		let fetch = async move {
			let (answer, ttl) = match fetch.await {
				Ok(answer) => (Ok(Arc::new(answer)), answer_ttl),
				Err(err) => {
					let error: String = format!("{err:#}").chars().take(MAX_LOGGED_CHARS).collect();
					tracing::warn!(error, "analytics did not answer as agreed");
					(Err(Unavailable), failure_ttl)
				}
			};
			*slot = Some(Remembered {
				until: Instant::now() + ttl,
				answer: answer.clone(),
			});
			// Nobody to tell when the caller hung up; the slot has the answer for the others.
			tell.send(answer).ok();
		};
		{
			let mut fetches = self.fetches.lock().unwrap_or_else(PoisonError::into_inner);
			while fetches.try_join_next().is_some() {}
			fetches.spawn(fetch.in_current_span());
		}
		told.await.map_err(|_| {
			tracing::error!("a read of analytics ended without an answer");
			Unavailable
		})?
	}
}
impl<T> Default for Cached<T> {
	fn default() -> Self {
		Self {
			slot: Arc::default(),
			fetches: Mutex::default(),
		}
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
	ensure!(body.allocations.len() <= MAX_BUILDINGS, "{} buildings in {service}, over {MAX_BUILDINGS}", body.allocations.len());
	let mut left = WHOLE_FUND;
	let mut allocations: Vec<Allocation> = Vec::with_capacity(body.allocations.len());
	for AllocationBody { building_slug, weight, as_of } in body.allocations {
		ensure!(is_slug(&building_slug), "{building_slug:?} is not a building's slug");
		ensure!(allocations.iter().all(|a| a.building_slug != building_slug), "{building_slug:?} is in {service} twice");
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
	let mut names = HashMap::with_capacity(body.buildings.len());
	for BuildingBody { slug, name } in body.buildings {
		ensure!(is_slug(&slug), "{slug:?} is not a building's slug");
		ensure!((1..=MAX_NAME_BYTES).contains(&name.len()), "the name of {slug:?} has {} bytes", name.len());
		if let Some(first) = names.insert(slug, name) {
			bail!("a building is listed twice, once as {first:?}");
		}
	}
	Ok(names)
}

/// What the cabinet puts into a link; its schema refuses the whole answer over any other slug.
fn is_slug(raw: &str) -> bool {
	(1..=MAX_SLUG_BYTES).contains(&raw.len()) && raw.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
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

/// Whether `raw` is a day of the calendar, written `2026-12-24`.
fn is_date(raw: &str) -> bool {
	let shaped = raw.len() == 10 && raw.bytes().enumerate().all(|(i, b)| if matches!(i, 4 | 7) { b == b'-' } else { b.is_ascii_digit() });
	if !shaped {
		return false;
	}
	let (Ok(year), Ok(month), Ok(day)) = (raw[..4].parse::<u32>(), raw[5..7].parse::<u32>(), raw[8..].parse::<u32>()) else {
		return false;
	};
	let leap = year.is_multiple_of(4) && !year.is_multiple_of(100) || year.is_multiple_of(400);
	let days = match month {
		1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
		4 | 6 | 9 | 11 => 30,
		2 if leap => 29,
		2 => 28,
		_ => 0,
	};
	(1..=days).contains(&day)
}

/// The `host:port` of the analytics URL. The refusals end the boot and stand in its log, so they
/// say what is wrong and never quote the URL: an operator may have put a secret into it.
fn authority_of(base_url: &str) -> color_eyre::Result<String> {
	ensure!(!base_url.contains('@'), "the analytics URL must carry no credentials");
	let uri: Uri = base_url.parse().wrap_err("the analytics URL is not a URL")?;
	ensure!(
		uri.scheme_str() == Some("http"),
		"the analytics URL must start with http://: only plain http is spoken, inside the cluster"
	);
	ensure!(uri.path() == "/" && uri.query().is_none(), "the analytics URL must be an origin, without a path or a query");
	let authority = uri.authority().ok_or_else(|| eyre!("the analytics URL names no host"))?;
	// `port_u16` is `None` for a port it cannot read too.
	let port = match authority.as_str().strip_prefix(authority.host()) {
		Some("") => 80,
		Some(rest) => rest
			.strip_prefix(':')
			.filter(|port| port.bytes().all(|b| b.is_ascii_digit()))
			.and_then(|port| port.parse::<u16>().ok())
			.filter(|port| *port > 0)
			.ok_or_else(|| eyre!("the port of the analytics URL is not a number from 1 to 65535"))?,
		None => bail!("the analytics URL names no host"),
	};
	Ok(format!("{}:{port}", authority.host()))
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
			"http://analytics:590790",
			"http://analytics:65536",
			"http://analytics:",
			"http://analytics:0",
			"http://analytics:+80",
			"http://[::1]:",
			"not a url",
		] {
			assert!(Analytics::from_base_url(Some(raw)).is_err(), "{raw}");
		}
	}

	/// The boot prints the refusal, and logs are read by more people than the config is.
	#[test]
	fn a_refused_base_url_is_never_repeated() {
		for raw in [
			"https://user:secret@analytics",
			"http://user:secret@analytics",
			"http://user:secret@analytics/api",
			"http://user:secret@analytics:590790",
			"http://user:secret %@analytics",
			"user:secret@analytics",
			"http://user:secret%40analytics",
			"http://analytics/?token=secret",
			"https://analytics/secret",
		] {
			let err = authority_of(raw).expect_err(raw);
			assert!(!format!("{err:?} {err:#}").contains("secret"), "{err:#}");
		}
	}

	fn one_row(slug: &str, as_of: &str) -> Result<Vec<Allocation>, Report> {
		let body = json!({ "service": "fund", "allocations": [{ "building_slug": slug, "weight": "0.2500", "as_of": as_of }] });
		parse_allocations(&service("fund"), body.to_string().as_bytes())
	}

	fn names(rows: &[(&str, &str)]) -> Result<HashMap<String, String>, Report> {
		let rows: Vec<_> = rows.iter().map(|(slug, name)| json!({ "slug": slug, "name": name })).collect();
		parse_names(json!({ "buildings": rows }).to_string().as_bytes())
	}

	/// Rows without weight pass every check on the sum, so their number needs a limit of its own.
	#[test]
	fn a_fund_of_too_many_buildings_is_refused() {
		assert_eq!(allocations(&["0.0000"; 64]).unwrap().len(), 64);
		assert!(allocations(&["0.0000"; 65]).is_err());
	}

	#[test]
	fn a_building_listed_twice_refuses_the_answer() {
		let row = |weight: &str| json!({ "building_slug": "tms", "weight": weight, "as_of": "2026-12-24" });
		let body = json!({ "service": "fund", "allocations": [row("0.0000"), row("0.2500")] });
		assert!(parse_allocations(&service("fund"), body.to_string().as_bytes()).is_err());
		assert!(names(&[("tms", "One"), ("tms", "Another")]).is_err());
	}

	#[test]
	fn a_name_is_one_to_two_hundred_bytes() {
		for name in ["Q", &"n".repeat(200), &"é".repeat(100)] {
			assert_eq!(names(&[("tms", name)]).unwrap()["tms"], name);
		}
		for name in ["", &"n".repeat(201), &"é".repeat(101)] {
			assert!(names(&[("q1", "Q1 Tower"), ("tms", name)]).is_err(), "{} bytes", name.len());
		}
	}

	/// The page puts the slug into a link, and refuses the whole answer over one it does not take.
	#[test]
	fn a_slug_is_lowercase_letters_digits_and_hyphens() {
		for slug in ["q1", "vina2", "tms-hotel", &"a".repeat(64)] {
			assert!(one_row(slug, "2026-12-24").is_ok() && names(&[(slug, "A name")]).is_ok(), "{slug}");
		}
		for slug in ["", "TMS", "a b", "a/b", "../a", "a_b", "é", "a\n", &"a".repeat(65)] {
			assert!(one_row(slug, "2026-12-24").is_err(), "{slug:?}");
			assert!(names(&[(slug, "A name")]).is_err(), "{slug:?}");
		}
	}

	#[test]
	fn a_date_is_a_day_of_the_calendar() {
		for day in ["2026-01-01", "2026-12-31", "2026-04-30", "2024-02-29", "2000-02-29"] {
			assert!(one_row("tms", day).is_ok(), "{day}");
		}
		for day in [
			"2026-00-10",
			"2026-13-01",
			"2026-01-00",
			"2026-01-32",
			"2026-04-31",
			"2026-02-29",
			"1900-02-29",
			"2024-02-30",
			"2026-99-99",
			"2026-1-1",
			"26-12-24",
			"2026/12/24",
			"2026-12-24T00:00:00Z",
		] {
			assert!(one_row("tms", day).is_err(), "{day}");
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

	/// A caller who hangs up takes neither the answer from those who wait nor their time: the
	/// request already under way is the one they get.
	#[tokio::test]
	async fn callers_who_hang_up_do_not_make_the_others_ask_again() {
		let fake = Fake::default();
		let analytics = fake.serve().await;
		let fund = service("fund");
		let hangs_up = || timeout(Duration::from_millis(15), analytics.exposure(&fund, usdt("1")));
		let waits = async {
			tokio::time::sleep(Duration::from_millis(5)).await;
			analytics.exposure(&fund, usdt("1")).await
		};
		let (first, waiting, second) = tokio::join!(hangs_up(), waits, hangs_up());
		assert!(first.is_err() && second.is_err(), "both left before the answer came");
		assert_eq!(waiting, Ok(vec![]));
		assert_eq!(fake.calls(), 1);
	}

	/// The same with nobody left waiting: the answer is there for the next caller.
	#[tokio::test]
	async fn an_answer_nobody_waited_for_is_kept() {
		let fake = Fake::default();
		let analytics = fake.serve().await;
		let fund = service("fund");
		assert!(timeout(Duration::from_millis(15), analytics.exposure(&fund, usdt("1"))).await.is_err());
		tokio::time::sleep(Duration::from_millis(200)).await;
		assert_eq!(fake.calls(), 1);
		assert_eq!(analytics.exposure(&fund, usdt("1")).await, Ok(vec![]));
		assert_eq!(fake.calls(), 1);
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
