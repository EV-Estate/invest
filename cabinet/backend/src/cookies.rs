//! The cookies the BFF mints and reads. Names are `__Host-`-prefixed in production (HTTPS)
//! and bare in local dev, matching the frontend's `shared/config/cookies.ts` and
//! `shared/lib/csrf-client.ts`.
//!
//! `__Host-` pins a cookie to this exact host with `Path=/` and `Secure`: a sibling
//! subdomain of evinvest.ltd cannot set or shadow it, which is what makes the CSRF
//! double-submit sound without binding the token to the session row.

use std::convert::Infallible;

use axum::{
	extract::FromRequestParts,
	http::{HeaderMap, HeaderValue, header, request::Parts},
};

use crate::session::sign_in_tag;

/// How many sign-ins one browser may have in flight. Abandoned ones stay for ten minutes, and
/// without a bound a page that keeps opening the login would grow the `Cookie` header until
/// servers refuse it.
pub const MAX_SIGN_INS: usize = 8;

#[derive(Clone, Debug)]
pub struct CookieNames {
	/// The session id — HttpOnly, the only credential the browser holds.
	pub session: String,
	/// The readable double-submit token; mutating routes require it echoed in `x-ev-csrf`.
	pub csrf: String,
	/// The start of the names of the sign-ins in flight; see [`Self::sign_in`].
	sign_in: String,
	secure: bool,
}

impl CookieNames {
	pub fn new(secure: bool) -> Self {
		let prefix = if secure { "__Host-" } else { "" };
		Self {
			session: format!("{prefix}invest_session"),
			csrf: format!("{prefix}invest_csrf"),
			sign_in: format!("{prefix}invest_sign_in_"),
			secure,
		}
	}

	/// The cookie of one sign-in in flight, holding the `state` its callback must come back
	/// with: HttpOnly, ten minutes, cleared by that callback whatever it decides. One per
	/// state, so sign-ins started in two tabs do not overwrite each other.
	pub fn sign_in(&self, state: &str) -> String {
		format!("{}{}", self.sign_in, sign_in_tag(state))
	}

	/// The names of the sign-in cookies to drop so that one more keeps the browser at
	/// [`MAX_SIGN_INS`]. The earliest go first: a browser sends the cookies of one path in the
	/// order it was given them (RFC 6265 §5.4).
	pub fn surplus_sign_ins<'a>(&self, jar: &'a Cookies) -> Vec<&'a str> {
		let held: Vec<&str> = jar.0.iter().map(|(name, _)| name.as_str()).filter(|name| self.is_sign_in(name)).collect();
		let surplus = (held.len() + 1).saturating_sub(MAX_SIGN_INS);
		held.into_iter().take(surplus).collect()
	}

	/// Exactly a name [`Self::sign_in`] makes: another one goes into no `Set-Cookie`.
	fn is_sign_in(&self, name: &str) -> bool {
		name.strip_prefix(&self.sign_in)
			.is_some_and(|tag| tag.len() == 16 && tag.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
	}

	/// A `Set-Cookie` value. `SameSite=Lax`, not `Strict`: the callback is a top-level
	/// navigation from evinvest.ltd, and a link into the cabinet from the landing must
	/// arrive signed in. Cross-site POSTs are what Lax withholds, and the CSRF pair and the
	/// `Origin` check cover the rest.
	pub fn set(&self, name: &str, value: &str, max_age_secs: i64, http_only: bool) -> HeaderValue {
		let mut cookie = format!("{name}={value}; Path=/; Max-Age={}; SameSite=Lax", max_age_secs.max(0));
		if http_only {
			cookie.push_str("; HttpOnly");
		}
		if self.secure {
			cookie.push_str("; Secure");
		}
		// Names are ours and values are hex or base64url the BFF made, so this cannot fail;
		// if it ever did, a cookie that sets nothing beats a panic mid-response.
		HeaderValue::from_str(&cookie).unwrap_or_else(|_| {
			tracing::error!(cookie = name, "a cookie value is not a valid header value");
			HeaderValue::from_static("invalid=; Max-Age=0")
		})
	}

	pub fn clear(&self, name: &str) -> HeaderValue {
		self.set(name, "", 0, true)
	}
}

/// The request's cookies, parsed once. Values are taken as sent: the ones the BFF reads are
/// all its own and never percent-encoded.
#[derive(Clone, Debug, Default)]
pub struct Cookies(Vec<(String, String)>);

impl Cookies {
	pub fn from_headers(headers: &HeaderMap) -> Self {
		let pairs = headers
			.get_all(header::COOKIE)
			.iter()
			.filter_map(|value| value.to_str().ok())
			.flat_map(|line| line.split(';'))
			.filter_map(|pair| pair.trim().split_once('='))
			.map(|(name, value)| (name.trim().to_owned(), value.trim().to_owned()))
			.collect();
		Self(pairs)
	}

	/// The first cookie of that name with a non-empty value. First, because a browser sends
	/// the most specific path first, and every cookie here has `Path=/`.
	pub fn get(&self, name: &str) -> Option<&str> {
		self.0.iter().find(|(n, v)| n == name && !v.is_empty()).map(|(_, v)| v.as_str())
	}
}

impl<S: Send + Sync> FromRequestParts<S> for Cookies {
	type Rejection = Infallible;

	async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
		Ok(Self::from_headers(&parts.headers))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn production_cookies_are_host_locked_and_secure() {
		let names = CookieNames::new(true);
		assert_eq!(names.session, "__Host-invest_session");
		assert_eq!(names.csrf, "__Host-invest_csrf");
		let set = names.set(&names.session, "abc", 60, true);
		assert_eq!(set.to_str().unwrap(), "__Host-invest_session=abc; Path=/; Max-Age=60; SameSite=Lax; HttpOnly; Secure");
	}

	#[test]
	fn dev_cookies_drop_the_prefix_and_secure() {
		let names = CookieNames::new(false);
		let set = names.set(&names.csrf, "t", 60, false);
		assert_eq!(set.to_str().unwrap(), "invest_csrf=t; Path=/; Max-Age=60; SameSite=Lax");
	}

	#[test]
	fn each_sign_in_has_its_own_cookie_and_the_earliest_give_way() {
		let names = CookieNames::new(true);
		assert_ne!(names.sign_in("state-a"), names.sign_in("state-b"));
		assert!(names.sign_in("state-a").starts_with("__Host-invest_sign_in_"));

		let line = |n: usize| (0..n).map(|i| format!("{}=v", names.sign_in(&i.to_string()))).collect::<Vec<_>>().join("; ");
		let jar = |line: String| {
			let mut headers = HeaderMap::new();
			headers.insert(header::COOKIE, line.parse().unwrap());
			Cookies::from_headers(&headers)
		};
		assert!(names.surplus_sign_ins(&jar(line(MAX_SIGN_INS - 1))).is_empty());
		assert_eq!(names.surplus_sign_ins(&jar(line(MAX_SIGN_INS + 1))), [names.sign_in("0"), names.sign_in("1")]);
		let foreign = format!("__Host-invest_sign_in_x=v; __Host-invest_session=s; {}", line(MAX_SIGN_INS - 1));
		assert!(names.surplus_sign_ins(&jar(foreign)).is_empty(), "only names this BFF makes count");
	}

	#[test]
	fn the_cookie_header_is_read_by_name() {
		let mut headers = HeaderMap::new();
		headers.insert(header::COOKIE, HeaderValue::from_static("a=1; invest_session=s1; empty=; invest_csrf=c1"));
		let jar = Cookies::from_headers(&headers);
		assert_eq!(jar.get("invest_session"), Some("s1"));
		assert_eq!(jar.get("invest_csrf"), Some("c1"));
		assert_eq!(jar.get("empty"), None);
		assert_eq!(jar.get("missing"), None);
	}
}
