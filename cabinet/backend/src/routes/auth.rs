//! Signing in as concierge's relying party `invest`, and the session endpoints the cabinet
//! reads. The flow is in [`crate::session`]; this module is its HTTP face.

use std::time::Duration;

use axum::{
	Json,
	extract::{Query, State, rejection::QueryRejection},
	http::{HeaderMap, HeaderValue, StatusCode, header},
	response::{IntoResponse, Response},
};
use evconcierge_client::{ClientTokens, ConciergeError, Me, Prompt};
use invest_domain::authz::Permission;
use serde::{Deserialize, Serialize};
use tonic::Code;

use crate::{
	cookies::Cookies,
	error::ApiError,
	now_secs,
	routes::{ct_str_eq, expected_user, verify_csrf},
	session::{Pending, ProofError, Purpose, SESSION_MAX_SECS, SIGN_IN_TTL_SECS, SessionError, SessionKey, SignInTarget, random_token},
	state::AppState,
};

/// Where a sign-in lands when the login names no page — the cabinet's root, which the
/// frontend sends on to the reader's locale.
const HOME: &str = "/cabinet";

/// The longest `return_to` taken. A page path with its query; anything longer is not one
/// of the cabinet's links.
const MAX_RETURN_TO: usize = 2048;

/// The query parameter that tells a cabinet page why the sign-in that led to it failed.
const AUTH_ERROR: &str = "auth_error";

/// How long a callback may take. Under the router's deadline, whose bare 504 would leave the
/// browser on an error in JSON with the sign-in's cookie still set.
const CALLBACK_DEADLINE: Duration = Duration::from_secs(13);

#[derive(Deserialize)]
pub struct LoginQuery {
	return_to: Option<String>,
	prompt: Option<String>,
	auth_error: Option<String>,
}
/// `GET /cabinet/api/auth/login?return_to=&prompt=&auth_error=` — start a sign-in: a state and
/// PKCE verifier recorded server-side, the state in an HttpOnly cookie, and the browser sent to
/// concierge's `authorize`. Silent when the evinvest.ltd session already exists, unless
/// `prompt=select_account` asks for the account chooser; any other `prompt` is ignored.
///
/// With `auth_error` the browser is back here from a sign-in that failed: it goes on to its
/// page with that error. Starting over would send it round again without anyone asking.
pub async fn login(State(st): State<AppState>, jar: Cookies, query: Result<Query<LoginQuery>, QueryRejection>) -> Response {
	let Ok(Query(q)) = query else {
		return give_up(HOME, AuthError::Failed);
	};
	let return_to = return_target(q.return_to.as_deref());
	if let Some(error) = q.auth_error.as_deref() {
		return go_to(&with_auth_error(return_to.as_deref().unwrap_or(HOME), Some(passed_on(error))));
	}
	let Some(return_to) = return_to else {
		return give_up(HOME, AuthError::BadReturn);
	};
	let prompt = (q.prompt.as_deref() == Some("select_account")).then_some(Prompt::SelectAccount);
	start(&st, &jar, &return_to, Purpose::SignIn { prompt }).await
}
#[derive(Deserialize)]
pub struct ReauthQuery {
	return_to: Option<String>,
}
/// `GET /cabinet/api/auth/reauth?return_to=` — the signed-in person confirms their sign-in for
/// one owner-level act (D24(1)): the same round trip as the login, but concierge is asked with
/// `max_age=0` to make them sign in again, and the callback keeps what it brings back as this
/// session's proof instead of opening a session. Started by the cabinet when an act answers
/// 403 `reauth_required`.
pub async fn reauth(State(st): State<AppState>, jar: Cookies, query: Result<Query<ReauthQuery>, QueryRejection>) -> Response {
	let Ok(Query(q)) = query else {
		return give_up(HOME, AuthError::Failed);
	};
	let Some(return_to) = return_target(q.return_to.as_deref()) else {
		return give_up(HOME, AuthError::BadReturn);
	};
	let Some(cookie) = jar.get(&st.cookies.session) else {
		return give_up(&return_to, AuthError::SessionEnded);
	};
	// Read, and its tokens rotated if due, so a confirmation is started only for a live session.
	match st.sessions.resolve(cookie, now_secs()).await {
		Ok(session) => start(&st, &jar, &return_to, Purpose::Confirm(&session.key)).await,
		Err(SessionError::Missing | SessionError::Rejected) => give_up(&return_to, AuthError::SessionEnded),
		Err(SessionError::Unavailable) => give_up(&return_to, AuthError::Unavailable),
		Err(SessionError::Internal(err)) => {
			report(&err, "reading the session a confirmation is for");
			give_up(&return_to, AuthError::Internal)
		}
	}
}
#[derive(Deserialize)]
pub struct CallbackQuery {
	code: Option<String>,
	state: Option<String>,
	error: Option<String>,
}
/// `GET /cabinet/auth/callback` — finish a sign-in. The code is presented to concierge
/// only when this browser holds the cookie of the URL's state and its record has not been
/// redeemed: a callback URL that leaked, or one an attacker started in their own browser and
/// fed to a victim (login CSRF), stops here.
///
/// Every way it can fail ends on a page of the cabinet with a word in `auth_error` — the page
/// the sign-in was for once its record is redeemed, the cabinet's root before that. What
/// concierge said is not passed on.
pub async fn callback(State(st): State<AppState>, jar: Cookies, query: Result<Query<CallbackQuery>, QueryRejection>) -> Response {
	let Ok(Query(q)) = query else {
		return give_up(HOME, AuthError::Invalid);
	};
	let Some(state) = q.state.as_deref().filter(|s| !s.is_empty()) else {
		return give_up(HOME, AuthError::Invalid);
	};
	let cookie = st.cookies.sign_in(state);
	let mut res = if jar.get(&cookie).is_some_and(|held| ct_str_eq(held, state)) {
		let mut return_to = HOME.to_owned();
		let finished = tokio::time::timeout(CALLBACK_DEADLINE, finish(&st, &jar, state, &q, &mut return_to)).await;
		finished.unwrap_or_else(|_| {
			tracing::warn!("a sign-in callback was not finished in time");
			give_up(&return_to, AuthError::Unavailable)
		})
	} else {
		tracing::info!("sign-in callback without this browser's state; the code is not presented");
		give_up(HOME, AuthError::Invalid)
	};
	// The cookie is single-use whatever was decided; other tabs' sign-ins keep theirs.
	res.headers_mut().append(header::SET_COOKIE, st.cookies.clear(&cookie));
	res
}
/// `POST /cabinet/api/auth/logout` — CSRF- and Origin-checked: this browser's session is
/// closed and its cookies cleared. The evinvest.ltd session is concierge's, ended by its
/// confirm page the cabinet navigates to next. Unlike the other mutations it asks concierge
/// nothing: signing out has to work while concierge is down.
pub async fn logout(State(st): State<AppState>, jar: Cookies, headers: HeaderMap) -> Result<Response, ApiError> {
	if !verify_csrf(&st, &jar, &headers) {
		return Err(ApiError::Csrf);
	}
	if let Some(key) = jar.get(&st.cookies.session).and_then(SessionKey::of_cookie) {
		if let Some(user_id) = st.sessions.standing(&key, now_secs()).await.map_err(ApiError::Internal)? {
			expected_user(&headers, user_id)?;
		}
		if let Some(user_id) = st.sessions.close(&key).await.map_err(ApiError::Internal)? {
			tracing::info!(%user_id, "signed out");
		}
	}
	Ok(signed_out(&st, StatusCode::NO_CONTENT.into_response()))
}
/// The cabinet's `SessionInfo` (`shared/contracts/admin.ts`). camelCase, unlike the rest of
/// this wire, because that is the shape the frontend reads for this one endpoint.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
	authenticated: bool,
	#[serde(skip_serializing_if = "Option::is_none")]
	user: Option<SessionUser>,
	permissions: Vec<String>,
}
impl SessionInfo {
	fn guest() -> Self {
		Self {
			authenticated: false,
			user: None,
			permissions: Vec::new(),
		}
	}

	fn of(me: Me) -> Self {
		let holds = |p: Permission| me.permissions.iter().any(|held| held == p.as_str());
		let (manage, value) = (holds(Permission::AllocationManage), holds(Permission::ValuationPost));
		// The console has no single permission (frontend `route-permissions.ts`): anyone who
		// may administer allocations or post their valuations sees it. `role` only picks the
		// rail entries: the fees screen is `admin`'s, and the fee routes need AllocationManage.
		let role = if manage {
			"admin"
		} else if value {
			"operator"
		} else {
			"investor"
		};
		Self {
			authenticated: true,
			user: Some(SessionUser {
				user_id: me.user_id.to_string(),
				email: me.email,
				email_verified: me.email_verified,
				username: Some(me.username).filter(|u| !u.is_empty()),
				status: me.status,
				role,
				is_admin: manage || value,
				role_is_break_glass: false,
			}),
			permissions: me.permissions,
		}
	}
}

/// `GET /cabinet/api/auth/session` — the principal, or a guest. Rotates the tokens behind
/// the session when they are about to lapse, so the cabinet's session keeper reading this
/// every few minutes keeps the session alive. `GetMe` goes through the one-minute cache the
/// console's reads use: a keeper or a page full of components reading this costs concierge
/// at most one call a minute per session, and a revoked grant shows within that minute.
///
/// It touches neither the session cookie nor a CSRF token that serves: this answer may come
/// seconds after its request, and the browser may hold the cookies of a new sign-in by then.
/// The one cookie it sets is a CSRF token for a live session that has none, which could
/// otherwise not even be signed out.
///
/// A guest is 200, not 401: the frontend reads a non-2xx as "unknown" (offline, BFF down)
/// and must be able to tell it from "signed out". The cookie of a session that is gone stays,
/// for the same reason: it opens nothing, and the next sign-in replaces it.
pub async fn session(State(st): State<AppState>, jar: Cookies) -> Result<Response, ApiError> {
	let Some(cookie) = jar.get(&st.cookies.session) else {
		return Ok(no_store(Json(SessionInfo::guest()).into_response()));
	};
	let resolved = st.sessions.resolve(cookie, now_secs()).await;
	let read = match resolved {
		Ok(session) => st.sessions.me(&session, false).await.map(|me| (session.key, me)),
		Err(err) => Err(err),
	};
	match read {
		Ok((key, me)) => {
			// Closed while `GetMe` was asked, by a sign-out or a new sign-in in another tab.
			if !st.sessions.is_live(&key, now_secs()).await.map_err(ApiError::Internal)? {
				return Ok(no_store(Json(SessionInfo::guest()).into_response()));
			}
			let mut res = no_store(Json(SessionInfo::of(me)).into_response());
			if !jar.get(&st.cookies.csrf).is_some_and(is_csrf_token) {
				let token = random_token().map_err(ApiError::Internal)?;
				res.headers_mut().append(header::SET_COOKIE, st.cookies.set(&st.cookies.csrf, &token, SESSION_MAX_SECS, false));
			}
			Ok(res)
		}
		Err(SessionError::Missing | SessionError::Rejected) => Ok(no_store(Json(SessionInfo::guest()).into_response())),
		Err(err) => Err(err.into()),
	}
}
/// Why a sign-in or a confirmation did not go through, as the cabinet's page is told it in
/// `auth_error`. The words are the frontend's contract: it keeps their texts, in every locale.
/// The first three are also concierge's own, so its sign-in element words them itself.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum AuthError {
	/// The person gave the sign-in up, or their account is not active: concierge answers
	/// `access_denied` to both.
	Denied,
	/// This browser holds no such sign-in in flight: expired, already used, started elsewhere,
	/// or a link that is not whole.
	Invalid,
	/// concierge did not take the code.
	Exchange,
	Internal,
	/// The account may not use the cabinet.
	NoAccess,
	/// concierge cannot be reached.
	Unavailable,
	/// Any other error concierge or a page named.
	Failed,
	/// The login was asked to come back to a page outside the cabinet.
	BadReturn,
	/// The session to confirm has ended.
	SessionEnded,
	/// The confirmation was dismissed, or concierge did not show a fresh sign-in.
	NotConfirmed,
	/// The confirmation was made with another account than the session's.
	OtherAccount,
}

impl AuthError {
	fn code(self) -> &'static str {
		match self {
			Self::Denied => "denied",
			Self::Invalid => "invalid",
			Self::Exchange => "exchange",
			Self::Internal => "internal",
			Self::NoAccess => "no_access",
			Self::Unavailable => "unavailable",
			Self::Failed => "failed",
			Self::BadReturn => "bad_return",
			Self::SessionEnded => "session_ended",
			Self::NotConfirmed => "not_confirmed",
			Self::OtherAccount => "other_account",
		}
	}
}

/// The page to land on after signing in, if `raw` is a path inside the cabinet. Refused:
/// anything outside `/cabinet` (an open redirect off the sign-in), a scheme-relative
/// `//host`, a backslash a browser may read as a slash, a dot segment (`/cabinet/../x`
/// leaves the cabinet once the browser resolves it, `%2e` included), and anything that is
/// not visible ASCII.
pub(crate) fn return_target(raw: Option<&str>) -> Option<String> {
	let Some(raw) = raw.filter(|r| !r.is_empty()) else {
		return Some(HOME.to_owned());
	};
	if raw.len() > MAX_RETURN_TO || !raw.bytes().all(|b| b.is_ascii_graphic()) {
		return None;
	}
	let rest = raw.strip_prefix(HOME)?;
	if !(rest.is_empty() || rest.starts_with('/') || rest.starts_with('?')) {
		return None;
	}
	let path = raw.split(['?', '#']).next().unwrap_or(raw);
	let lowered = path.to_ascii_lowercase();
	if raw.contains('\\') || path.contains("//") || lowered.contains("..") || lowered.contains("%2e") || lowered.contains("%2f") || lowered.contains("%5c") {
		return None;
	}
	Some(raw.to_owned())
}

/// `return_to` with `auth_error=<code>` as its only one, or with none: a page asked for after a
/// failure must not say so again once the sign-in succeeds. It comes first in the query, so
/// that no other spelling of the name is read before it.
fn with_auth_error(return_to: &str, code: Option<&str>) -> String {
	let (page, fragment) = return_to.split_once('#').map_or((return_to, None), |(page, fragment)| (page, Some(fragment)));
	let (path, query) = page.split_once('?').unwrap_or((page, ""));
	let kept = query.split('&').filter(|pair| !pair.is_empty() && pair.split('=').next() != Some(AUTH_ERROR));
	let query: Vec<String> = code.map(|code| format!("{AUTH_ERROR}={code}")).into_iter().chain(kept.map(str::to_owned)).collect();
	let mut url = path.to_owned();
	if !query.is_empty() {
		url.push('?');
		url.push_str(&query.join("&"));
	}
	if let Some(fragment) = fragment {
		url.push('#');
		url.push_str(fragment);
	}
	url
}

/// End a sign-in that failed on a page of the cabinet, which says why in the reader's
/// language. `return_to` has passed [`return_target`].
fn give_up(return_to: &str, why: AuthError) -> Response {
	go_to(&with_auth_error(return_to, Some(why.code())))
}

fn go_to(page: &str) -> Response {
	match HeaderValue::from_str(page) {
		Ok(location) => private((StatusCode::SEE_OTHER, [(header::LOCATION, location)]).into_response()),
		// `return_target` lets visible ASCII through and nothing else.
		Err(_) => private(ApiError::Internal(color_eyre::eyre::eyre!("a page to return to is not a header value")).into_response()),
	}
}

/// An `auth_error` another page passed on: a word, or `failed` for anything else — it goes
/// into a URL and is matched against known words, never shown.
fn passed_on(raw: &str) -> &str {
	let is_word = (1..=64).contains(&raw.len()) && raw.bytes().all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'_'));
	if is_word { raw } else { AuthError::Failed.code() }
}

/// The sign-in's answers carry a code or a state in their URLs: kept out of caches and out
/// of the `Referer` of whatever the page loads next.
fn private(mut res: Response) -> Response {
	let h = res.headers_mut();
	h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
	res
}

fn report(err: &color_eyre::Report, what: &str) {
	tracing::error!(error = ?err, "{what}");
}

/// Record a sign-in and send the browser to concierge's `authorize`.
async fn start(st: &AppState, jar: &Cookies, return_to: &str, purpose: Purpose<'_>) -> Response {
	let redirect_uri = st.config.redirect_uri();
	let target = SignInTarget {
		concierge_origin: st.config.concierge_public_origin.trim_end_matches('/'),
		client_id: &st.config.concierge_client_id,
		redirect_uri: &redirect_uri,
	};
	let begun = match st.sessions.begin(target, &with_auth_error(return_to, None), purpose, now_secs()).await {
		Ok(begun) => begun,
		Err(err) => {
			report(&err, "starting a sign-in");
			return give_up(return_to, AuthError::Internal);
		}
	};
	let Ok(location) = HeaderValue::from_str(&begun.authorize_url) else {
		tracing::error!("the authorize URL is not a header value: CONCIERGE_PUBLIC_ORIGIN or CONCIERGE_CLIENT_ID is wrong");
		return give_up(return_to, AuthError::Internal);
	};
	let mut res = private((StatusCode::FOUND, [(header::LOCATION, location)]).into_response());
	let h = res.headers_mut();
	for name in st.cookies.surplus_sign_ins(jar) {
		h.append(header::SET_COOKIE, st.cookies.clear(name));
	}
	h.append(header::SET_COOKIE, st.cookies.set(&st.cookies.sign_in(&begun.state), &begun.state, SIGN_IN_TTL_SECS, true));
	res
}

/// [`callback`] for a state this browser holds. `return_to` is set to the sign-in's page as
/// soon as it is known, for a caller that stops waiting.
async fn finish(st: &AppState, jar: &Cookies, state: &str, q: &CallbackQuery, return_to: &mut String) -> Response {
	let now = now_secs();
	let pending = match st.sessions.redeem(state, now).await {
		Ok(Some(pending)) => pending,
		Ok(None) => {
			tracing::info!("sign-in callback with a state already redeemed or expired; the code is not presented");
			return give_up(HOME, AuthError::Invalid);
		}
		Err(err) => {
			report(&err, "redeeming a sign-in");
			return give_up(HOME, AuthError::Internal);
		}
	};
	return_to.clone_from(&pending.return_to);
	let fail = |why| give_up(&pending.return_to, why);
	if let Some(error) = q.error.as_deref() {
		return fail(match error {
			// concierge's one word for a confirmation dismissed or come back to too late, and for
			// an ordinary sign-in refused.
			"access_denied" if pending.reauth_for.is_some() => AuthError::NotConfirmed,
			"access_denied" => AuthError::Denied,
			"temporarily_unavailable" => AuthError::Unavailable,
			_ => {
				// Debug: the caller's own string.
				tracing::warn!(error = ?error.chars().take(64).collect::<String>(), "concierge answered a sign-in with an error");
				AuthError::Failed
			}
		});
	}
	let Some(code) = q.code.as_deref().filter(|c| !c.is_empty()) else {
		return fail(AuthError::Invalid);
	};
	// A confirmation belongs to the session that started it: in any other browser its code is
	// not presented.
	if let Some(for_session) = pending.reauth_for
		&& !jar
			.get(&st.cookies.session)
			.and_then(SessionKey::of_cookie)
			.is_some_and(|key| ct_str_eq_bytes(key.as_bytes(), for_session.as_bytes()))
	{
		tracing::info!("a confirmation came back to a browser without its session; the code is not presented");
		return fail(AuthError::SessionEnded);
	}
	let tokens = match st.sessions.concierge().exchange_code(code, &st.config.redirect_uri(), &pending.verifier).await {
		Ok(tokens) => tokens,
		Err(ConciergeError::Refused { code: Code::PermissionDenied }) => return fail(AuthError::NoAccess),
		// A spent or forged code, or a verifier that does not answer the challenge.
		Err(ConciergeError::Refused { .. } | ConciergeError::Rejected { .. }) => return fail(AuthError::Exchange),
		Err(err) if err.is_transient() => {
			tracing::warn!(error = %err, "concierge unavailable at the sign-in callback");
			return fail(AuthError::Unavailable);
		}
		Err(err) => {
			report(&color_eyre::Report::new(err), "redeeming a sign-in code");
			return fail(AuthError::Internal);
		}
	};
	if pending.reauth_for.is_some() {
		return confirmed(st, jar, &pending, &tokens, now).await;
	}
	// Signing in again from a browser with a session: the old one is closed, not orphaned.
	if let Some(old) = jar.get(&st.cookies.session).and_then(SessionKey::of_cookie)
		&& let Err(err) = st.sessions.close(&old).await
	{
		report(&err, "closing the session a new sign-in replaces");
		return fail(AuthError::Internal);
	}
	let opened = match st.sessions.open(&tokens, now).await {
		Ok(opened) => opened,
		Err(err) => {
			report(&err, "opening a session");
			return fail(AuthError::Internal);
		}
	};
	tracing::info!(user_id = %tokens.user_id, "signed in");
	let mut res = go_to(&pending.return_to);
	// As long as a session can last at all: when this one ends is its row's to say, and a
	// cookie that outlives the row opens nothing.
	let h = res.headers_mut();
	h.append(header::SET_COOKIE, st.cookies.set(&st.cookies.session, &opened.cookie, SESSION_MAX_SECS, true));
	h.append(header::SET_COOKIE, st.cookies.set(&st.cookies.csrf, &opened.csrf, SESSION_MAX_SECS, false));
	res
}

/// The end of a confirmation: the token concierge issued becomes the session's proof, and the
/// browser goes back to the page that asked. The session itself and its cookies stay as they
/// were.
async fn confirmed(st: &AppState, jar: &Cookies, pending: &Pending, tokens: &ClientTokens, now: i64) -> Response {
	let fail = |why| give_up(&pending.return_to, why);
	// The callback compared this cookie with the confirmation's session before the code went out.
	let Some(cookie) = jar.get(&st.cookies.session) else {
		return fail(AuthError::SessionEnded);
	};
	match st.sessions.keep_proof(cookie, tokens, now).await {
		Ok(()) => {
			tracing::info!(user_id = %tokens.user_id, "sign-in confirmed for an owner-level act");
			go_to(&pending.return_to)
		}
		Err(ProofError::SessionGone) => fail(AuthError::SessionEnded),
		Err(ProofError::OtherUser) => {
			tracing::warn!(user_id = %tokens.user_id, "a confirmation signed in another user than the session's; not kept");
			fail(AuthError::OtherAccount)
		}
		Err(ProofError::NotFresh) => {
			tracing::warn!(user_id = %tokens.user_id, "concierge answered a confirmation without a fresh sign-in; not kept");
			fail(AuthError::NotConfirmed)
		}
		Err(ProofError::Internal(err)) => {
			report(&err, "keeping a confirmed sign-in");
			fail(AuthError::Internal)
		}
	}
}

fn ct_str_eq_bytes(a: &[u8], b: &[u8]) -> bool {
	use subtle::ConstantTimeEq;
	a.len() == b.len() && a.ct_eq(b).into()
}

fn signed_out(st: &AppState, mut res: Response) -> Response {
	let h = res.headers_mut();
	h.append(header::SET_COOKIE, st.cookies.clear(&st.cookies.session));
	h.append(header::SET_COOKIE, st.cookies.clear(&st.cookies.csrf));
	h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	res
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionUser {
	user_id: String,
	email: String,
	email_verified: bool,
	#[serde(skip_serializing_if = "Option::is_none")]
	username: Option<String>,
	status: String,
	role: &'static str,
	is_admin: bool,
	/// Always false: break-glass is banking's and concierge's, and invest grants nothing on it.
	role_is_break_glass: bool,
}

/// Whether a CSRF cookie is one the page can echo and [`verify_csrf`] will take.
fn is_csrf_token(value: &str) -> bool {
	(1..=128).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn no_store(mut res: Response) -> Response {
	res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
	res
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_page_inside_the_cabinet_is_returned_to() {
		for ok in ["/cabinet", "/cabinet/", "/cabinet/ru/invest", "/cabinet/ru/invest/quy-nhon/trade?tab=orders", "/cabinet?x=1"] {
			assert_eq!(return_target(Some(ok)).as_deref(), Some(ok), "{ok}");
		}
		assert_eq!(return_target(None).as_deref(), Some("/cabinet"));
		assert_eq!(return_target(Some("")).as_deref(), Some("/cabinet"));
	}

	#[test]
	fn anything_outside_the_cabinet_is_refused() {
		for bad in [
			"/",
			"/admin",
			"/cabinetx",
			"/cabinet-evil",
			"https://evil.test/cabinet",
			"//evil.test/cabinet",
			"/cabinet//evil.test",
			"/cabinet/../admin",
			"/cabinet/%2e%2e/admin",
			"/cabinet/%2E%2E/admin",
			"/cabinet/%2fevil",
			"/cabinet\\evil",
			"/cabinet/\u{7f}",
			"/cabinet/ru invest",
			"cabinet",
		] {
			assert_eq!(return_target(Some(bad)), None, "{bad:?}");
		}
		assert_eq!(return_target(Some(&format!("/cabinet/{}", "a".repeat(MAX_RETURN_TO)))), None);
	}

	#[test]
	fn a_page_carries_one_auth_error_and_keeps_the_rest() {
		for (page, with, without) in [
			("/cabinet", "/cabinet?auth_error=denied", "/cabinet"),
			(
				"/cabinet/ru/invest?tab=book&x=",
				"/cabinet/ru/invest?auth_error=denied&tab=book&x=",
				"/cabinet/ru/invest?tab=book&x=",
			),
			("/cabinet?auth_error=old&tab=book&auth_error", "/cabinet?auth_error=denied&tab=book", "/cabinet?tab=book"),
			("/cabinet/en?x=1#row?2", "/cabinet/en?auth_error=denied&x=1#row?2", "/cabinet/en?x=1#row?2"),
			("/cabinet/en#top", "/cabinet/en?auth_error=denied#top", "/cabinet/en#top"),
		] {
			assert_eq!(with_auth_error(page, Some("denied")), with);
			assert_eq!(with_auth_error(page, None), without);
		}
	}

	#[test]
	fn only_a_word_is_passed_on_as_an_auth_error() {
		assert_eq!(passed_on("provider_taken"), "provider_taken");
		for raw in ["", "Denied", "a b", "x&y=1", "<b>", "x\r\ny", &"a".repeat(65)] {
			assert_eq!(passed_on(raw), "failed", "{raw:?}");
		}
	}
}

/// The sign-in and the session against a real Postgres and a fake concierge (S2-13).
#[cfg(test)]
mod flow_tests {
	use axum::http::{StatusCode, header};

	use crate::{
		now_secs,
		routes::test_support::{CSRF, Harness, INVESTOR, MANAGER, Refresh, Signed, USER, request, set_cookies, sign_in_cookie, sign_in_state, spent_sign_in},
	};

	fn location(headers: &axum::http::HeaderMap) -> String {
		headers.get(header::LOCATION).and_then(|v| v.to_str().ok()).expect("a Location").to_owned()
	}

	fn query_param(url: &str, name: &str) -> String {
		let query = url.split_once('?').expect("a query").1;
		query
			.split('&')
			.find_map(|pair| pair.strip_prefix(&format!("{name}=")))
			.unwrap_or_else(|| panic!("{name} in {url}"))
			.to_owned()
	}

	/// Login → concierge → callback, as a browser runs it. Answers the callback's status, its
	/// headers, and the state the login issued.
	async fn sign_in_through_concierge(h: &Harness, return_to: &str) -> (StatusCode, axum::http::HeaderMap) {
		let (status, _, headers) = h.send(request("GET", &format!("/cabinet/api/auth/login?return_to={return_to}"), None, None, false)).await;
		assert_eq!(status, StatusCode::FOUND);
		let authorize = location(&headers);
		h.concierge.expect_challenge(&query_param(&authorize, "code_challenge"));
		let state = sign_in_state(&headers);
		let callback = axum::http::Request::builder()
			.uri(format!("/cabinet/auth/callback?code=the-code&state={state}"))
			.header(header::COOKIE, sign_in_cookie(&state))
			.body(axum::body::Body::empty())
			.unwrap();
		let (status, _, headers) = h.send(callback).await;
		(status, headers)
	}

	#[tokio::test]
	async fn login_sends_the_browser_to_concierge_with_pkce_and_a_bound_state() {
		let Some(h) = Harness::new(None).await else { return };
		let (status, _, headers) = h.send(request("GET", "/cabinet/api/auth/login?return_to=/cabinet/ru/invest", None, None, false)).await;
		assert_eq!(status, StatusCode::FOUND);
		let authorize = location(&headers);
		assert!(authorize.starts_with("https://concierge.test/api/auth/authorize?"), "{authorize}");
		assert_eq!(query_param(&authorize, "client_id"), "invest");
		assert_eq!(query_param(&authorize, "redirect_uri"), "http%3A%2F%2Finvest.test%2Fcabinet%2Fauth%2Fcallback");
		assert_eq!(query_param(&authorize, "code_challenge_method"), "S256");
		let state = query_param(&authorize, "state");
		assert_eq!(sign_in_state(&headers), state, "the browser carries the state it was sent with");
		let raw = headers.get(header::SET_COOKIE).unwrap().to_str().unwrap();
		assert!(raw.contains("HttpOnly") && raw.contains("SameSite=Lax"), "{raw}");
		assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
	}

	#[tokio::test]
	async fn a_return_to_outside_the_cabinet_is_refused_before_anything_is_recorded() {
		let Some(h) = Harness::new(None).await else { return };
		for bad in ["https://evil.test/cabinet", "//evil.test", "/admin", "/cabinet/../admin"] {
			let (status, _, headers) = h.send(request("GET", &format!("/cabinet/api/auth/login?return_to={bad}"), None, None, false)).await;
			assert_eq!((status, location(&headers).as_str()), (StatusCode::SEE_OTHER, "/cabinet?auth_error=bad_return"), "{bad}");
			assert!(set_cookies(&headers).is_empty(), "{bad}: no sign-in is started");
		}
	}

	#[tokio::test]
	async fn the_callback_opens_a_session_and_lands_on_the_page() {
		let Some(h) = Harness::new(None).await else { return };
		h.concierge.grant(INVESTOR);
		let (status, headers) = sign_in_through_concierge(&h, "/cabinet/ru/invest").await;
		assert_eq!(status, StatusCode::SEE_OTHER);
		assert_eq!(location(&headers), "/cabinet/ru/invest");
		let cookies = set_cookies(&headers);
		assert!(spent_sign_in(&headers), "the sign-in cookie is spent");
		let session = cookies.get("invest_session").expect("a session cookie").clone();
		let csrf = cookies.get("invest_csrf").expect("a CSRF cookie").clone();
		assert_eq!(session.len(), 64);
		assert_ne!(session, csrf);
		assert_eq!(h.session_rows(&session).await, 1);
		assert_eq!(h.concierge.exchanges(), 1);

		let signed = crate::routes::test_support::Signed {
			cookie: format!("invest_session={session}; invest_csrf={csrf}"),
			session,
		};
		let (status, body, _) = h.send(request("GET", "/cabinet/api/auth/session", Some(&signed), None, false)).await;
		assert_eq!(status, StatusCode::OK);
		assert_eq!(body["authenticated"], true);
		assert_eq!(body["user"]["userId"], USER.to_string());
		assert_eq!(body["user"]["isAdmin"], false);
		assert_eq!(body["permissions"], serde_json::json!(INVESTOR));
	}

	/// A callback carrying a state this browser never started — a leaked URL, or an
	/// attacker's own sign-in fed to a victim — never presents its code.
	#[tokio::test]
	async fn a_state_that_is_not_this_browsers_is_refused_before_the_code_is_presented() {
		let Some(h) = Harness::new(None).await else { return };
		let (_, _, headers) = h.send(request("GET", "/cabinet/api/auth/login", None, None, false)).await;
		let state = sign_in_state(&headers);
		for cookie in [
			String::new(),
			sign_in_cookie("someone-elses-state"),
			sign_in_cookie(&state).replace(&format!("={state}"), "=another-state"),
		] {
			let callback = axum::http::Request::builder()
				.uri(format!("/cabinet/auth/callback?code=the-code&state={state}"))
				.header(header::COOKIE, cookie)
				.body(axum::body::Body::empty())
				.unwrap();
			let (status, _, headers) = h.send(callback).await;
			assert_eq!((status, location(&headers).as_str()), (StatusCode::SEE_OTHER, "/cabinet?auth_error=invalid"));
			assert!(!set_cookies(&headers).contains_key("invest_session"));
		}
		assert_eq!(h.concierge.exchanges(), 0, "the code was never presented");
	}

	#[tokio::test]
	async fn a_replayed_callback_is_refused() {
		let Some(h) = Harness::new(None).await else { return };
		let (_, _, headers) = h.send(request("GET", "/cabinet/api/auth/login", None, None, false)).await;
		let state = sign_in_state(&headers);
		let callback = || {
			axum::http::Request::builder()
				.uri(format!("/cabinet/auth/callback?code=the-code&state={state}"))
				.header(header::COOKIE, sign_in_cookie(&state))
				.body(axum::body::Body::empty())
				.unwrap()
		};
		let (_, _, headers) = h.send(callback()).await;
		assert_eq!(location(&headers), "/cabinet");
		let (status, _, headers) = h.send(callback()).await;
		assert_eq!((status, location(&headers).as_str()), (StatusCode::SEE_OTHER, "/cabinet?auth_error=invalid"));
		assert!(!set_cookies(&headers).contains_key("invest_session"));
		assert_eq!(h.concierge.exchanges(), 1);
	}

	/// The verifier presented is the one recorded at the login: concierge refuses one that
	/// does not answer the challenge, and the BFF opens nothing.
	#[tokio::test]
	async fn a_verifier_that_does_not_answer_the_challenge_opens_no_session() {
		let Some(h) = Harness::new(None).await else { return };
		let (_, _, headers) = h.send(request("GET", "/cabinet/api/auth/login", None, None, false)).await;
		let state = sign_in_state(&headers);
		h.concierge.expect_challenge("a-challenge-from-another-sign-in");
		let callback = axum::http::Request::builder()
			.uri(format!("/cabinet/auth/callback?code=the-code&state={state}"))
			.header(header::COOKIE, sign_in_cookie(&state))
			.body(axum::body::Body::empty())
			.unwrap();
		let (_, _, headers) = h.send(callback).await;
		assert_eq!(location(&headers), "/cabinet?auth_error=exchange");
		assert!(!set_cookies(&headers).contains_key("invest_session"));
		assert_eq!(h.concierge.exchanges(), 1);
	}

	#[tokio::test]
	async fn a_guest_reads_as_signed_out_not_as_an_error() {
		let Some(h) = Harness::new(None).await else { return };
		let (status, body, _) = h.send(request("GET", "/cabinet/api/auth/session", None, None, false)).await;
		assert_eq!(status, StatusCode::OK);
		assert_eq!(body, serde_json::json!({ "authenticated": false, "permissions": [] }));
	}

	/// A session past its deadline is gone: the API answers 401 and the row is dropped.
	#[tokio::test]
	async fn an_expired_session_is_refused_and_dropped() {
		let Some(h) = Harness::new(None).await else { return };
		let tokens = evconcierge_client::ClientTokens {
			user_id: USER,
			access_token: "stale".into(),
			access_expires_at: now_secs() - 600,
			refresh_token: "stale-refresh".into(),
			refresh_expires_at: now_secs() - 1,
		};
		let opened = h.state.sessions.open(&tokens, now_secs() - 900).await.unwrap();
		let signed = crate::routes::test_support::Signed {
			cookie: format!("invest_session={}; invest_csrf={CSRF}", opened.cookie),
			session: opened.cookie,
		};
		let (status, _, _) = h.send(request("GET", "/cabinet/api/funds/positions", Some(&signed), None, false)).await;
		assert_eq!(status, StatusCode::UNAUTHORIZED);
		assert_eq!(h.session_rows(&signed.session).await, 0);
		assert_eq!(h.concierge.refreshes(), 0, "a dead session is not refreshed");
	}

	#[tokio::test]
	async fn a_lapsing_access_token_is_rotated_once_and_kept() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
		let (status, body, _) = h.send(request("GET", "/cabinet/api/auth/session", Some(&signed), None, false)).await;
		assert_eq!((status, body["authenticated"].clone()), (StatusCode::OK, serde_json::json!(true)));
		assert_eq!(h.concierge.refreshes(), 1);
		// The rotated token is good for minutes: the next read does not rotate again.
		let (status, _, _) = h.send(request("GET", "/cabinet/api/auth/session", Some(&signed), None, false)).await;
		assert_eq!(status, StatusCode::OK);
		assert_eq!(h.concierge.refreshes(), 1);
		let session = h.state.sessions.resolve(&signed.session, now_secs()).await.unwrap();
		assert!(session.access_token.contains("-rotated-"), "the row holds the rotated pair");
	}

	/// The database alone opens no session: the tokens are sealed under the cookie.
	#[tokio::test]
	async fn the_store_holds_no_token_in_clear() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(INVESTOR).await;
		let key = crate::session::SessionKey::of_cookie(&signed.session).unwrap();
		let (access, refresh): (Vec<u8>, Vec<u8>) = sqlx::query_as("SELECT access_sealed, refresh_sealed FROM cabinet.sessions WHERE id_hash = $1")
			.bind(key.as_bytes())
			.fetch_one(h.state.sessions.pool())
			.await
			.unwrap();
		for sealed in [&access, &refresh] {
			assert!(!sealed.windows(7).any(|w| w == b"refresh") && !sealed.windows(6).any(|w| w == b"invest"), "a token in clear");
		}
		let session = h.state.sessions.resolve(&signed.session, now_secs()).await.unwrap();
		assert_eq!(session.access_token, crate::routes::test_support::ACCESS_TOKEN, "and it opens under the cookie");
	}

	#[tokio::test]
	async fn the_session_reads_getme_once_a_minute() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(INVESTOR).await;
		for _ in 0..3 {
			assert_eq!(h.send(request("GET", "/cabinet/api/auth/session", Some(&signed), None, false)).await.0, StatusCode::OK);
		}
		assert_eq!(h.concierge.me_calls(), 1);
	}

	/// An access token whose payload says `token_version: 1`; `Harness::sign_in`'s opaque
	/// token carries no claim, so these sessions are opened by hand.
	const ISSUED_AT_VERSION_1: &str = "h.eyJzdWIiOiJ1IiwidG9rZW5fdmVyc2lvbiI6MX0.s";

	async fn session_with_token(h: &Harness, access_token: &str) -> crate::session::Session {
		h.concierge.grant(INVESTOR);
		let tokens = evconcierge_client::ClientTokens {
			user_id: USER,
			access_token: access_token.into(),
			access_expires_at: now_secs() + 300,
			refresh_token: "refresh".into(),
			refresh_expires_at: now_secs() + 86_400,
		};
		let opened = h.state.sessions.open(&tokens, now_secs()).await.unwrap();
		h.state.sessions.resolve(&opened.cookie, now_secs()).await.unwrap()
	}

	/// A token issued before a "revoke all" is refused by the session check even though
	/// concierge's `GetMe` still answers for it, and the session is closed.
	#[tokio::test]
	async fn a_token_issued_before_a_revoke_closes_the_session() {
		let Some(h) = Harness::new(None).await else { return };
		let session = session_with_token(&h, ISSUED_AT_VERSION_1).await;
		h.concierge.revoke_to(2);
		let err = h.state.sessions.me(&session, true).await.unwrap_err();
		assert!(matches!(err, crate::session::SessionError::Rejected), "{err:?}");
		assert!(!h.state.sessions.is_live(&session.key, now_secs()).await.unwrap(), "the session row is gone");
	}

	#[tokio::test]
	async fn a_token_at_the_accounts_version_is_accepted() {
		let Some(h) = Harness::new(None).await else { return };
		let session = session_with_token(&h, ISSUED_AT_VERSION_1).await;
		h.concierge.revoke_to(1);
		assert!(h.state.sessions.me(&session, true).await.is_ok());
		h.concierge.revoke_to(0);
		assert!(h.state.sessions.me(&session, true).await.is_ok(), "above the account's version");
	}

	/// The cached `GetMe` must not carry a revoked token across the revoke: once a fresh
	/// answer shows it, the cache entry is gone with the session, so a later read cannot be
	/// served from it.
	#[tokio::test]
	async fn the_getme_cache_does_not_outlive_the_revoked_session() {
		let Some(h) = Harness::new(None).await else { return };
		let session = session_with_token(&h, ISSUED_AT_VERSION_1).await;
		h.state.sessions.me(&session, false).await.unwrap();
		assert_eq!(h.concierge.me_calls(), 1);
		h.concierge.revoke_to(2);
		assert!(h.state.sessions.me(&session, true).await.is_err());
		// The entry would have answered here without a call to concierge.
		assert!(h.state.sessions.me(&session, false).await.is_err(), "no cached answer survives the revoke");
		assert_eq!(h.concierge.me_calls(), 3, "the second read went to concierge, not the cache");
	}

	/// concierge refusing the refresh (signed out on evinvest.ltd, suspended) ends the session
	/// here too: a guest answer, the row gone. The cookies are left alone — by now they may be
	/// a new sign-in's.
	#[tokio::test]
	async fn a_refused_refresh_signs_the_browser_out() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
		h.concierge.on_refresh(Refresh::Refuse);
		let (status, body, headers) = h.send(request("GET", "/cabinet/api/auth/session", Some(&signed), None, false)).await;
		assert_eq!(status, StatusCode::OK);
		assert_eq!(body["authenticated"], false);
		assert!(set_cookies(&headers).is_empty());
		assert_eq!(h.session_rows(&signed.session).await, 0);
	}

	/// concierge down is not a sign-out: 503, and the session survives for the next try.
	#[tokio::test]
	async fn concierge_down_at_a_rotation_keeps_the_session() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
		h.concierge.on_refresh(Refresh::Unavailable);
		let (status, _, _) = h.send(request("GET", "/cabinet/api/funds/positions", Some(&signed), None, false)).await;
		assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
		assert_eq!(h.session_rows(&signed.session).await, 1);
		h.concierge.on_refresh(Refresh::Rotate);
		let (status, body, _) = h.send(request("GET", "/cabinet/api/auth/session", Some(&signed), None, false)).await;
		assert_eq!((status, body["authenticated"].clone()), (StatusCode::OK, serde_json::json!(true)), "the lease was released");
	}

	#[tokio::test]
	async fn a_token_concierge_no_longer_honours_closes_the_session() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(INVESTOR).await;
		h.concierge.refuse_me();
		let (status, body, _) = h.send(request("GET", "/cabinet/api/auth/session", Some(&signed), None, false)).await;
		assert_eq!((status, body["authenticated"].clone()), (StatusCode::OK, serde_json::json!(false)));
		assert_eq!(h.session_rows(&signed.session).await, 0);
	}

	#[tokio::test]
	async fn logout_needs_the_csrf_pair_and_the_cabinets_origin() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(INVESTOR).await;
		let (status, _, _) = h.send(request("POST", "/cabinet/api/auth/logout", Some(&signed), None, false)).await;
		assert_eq!(status, StatusCode::FORBIDDEN, "no CSRF header");
		let mut cross_site = request("POST", "/cabinet/api/auth/logout", Some(&signed), None, true);
		cross_site.headers_mut().insert(header::ORIGIN, "https://evil.test".parse().unwrap());
		assert_eq!(h.send(cross_site).await.0, StatusCode::FORBIDDEN, "another origin");
		let mut no_origin = request("POST", "/cabinet/api/auth/logout", Some(&signed), None, true);
		no_origin.headers_mut().remove(header::ORIGIN);
		assert_eq!(h.send(no_origin).await.0, StatusCode::FORBIDDEN, "no origin at all");
		assert_eq!(h.session_rows(&signed.session).await, 1);

		let (status, _, headers) = h.send(request("POST", "/cabinet/api/auth/logout", Some(&signed), None, true)).await;
		assert_eq!(status, StatusCode::NO_CONTENT);
		assert_eq!(h.session_rows(&signed.session).await, 0);
		let cleared = set_cookies(&headers);
		assert_eq!((cleared["invest_session"].as_str(), cleared["invest_csrf"].as_str()), ("", ""));
	}

	/// A mutation from another origin is refused even with a matching CSRF pair, before
	/// invest-core is asked (it is a black hole here: reaching it would be a 5xx).
	#[tokio::test]
	async fn a_mutation_from_another_origin_is_refused() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(INVESTOR).await;
		let mut req = request("POST", "/cabinet/api/funds/subscribe", Some(&signed), Some(r#"{"service":"quy-nhon","amount":"10"}"#), true);
		req.headers_mut().insert(header::ORIGIN, "https://evil.test".parse().unwrap());
		let (status, body, _) = h.send(req).await;
		assert_eq!((status, body["error"].as_str()), (StatusCode::FORBIDDEN, Some("csrf")));
	}

	// ── a confirmed sign-in for an owner-level act (D24(1)) ─────────────────────

	const FEES_PAGE: &str = "/cabinet/ru/admin/fees";

	/// `auth/reauth` from a signed-in browser: answers the state it issued.
	async fn start_confirmation(h: &Harness, signed: &Signed) -> String {
		let (status, _, headers) = h
			.send(request("GET", &format!("/cabinet/api/auth/reauth?return_to={FEES_PAGE}"), Some(signed), None, false))
			.await;
		assert_eq!(status, StatusCode::FOUND);
		h.concierge.expect_challenge(&query_param(&location(&headers), "code_challenge"));
		sign_in_state(&headers)
	}

	/// The callback of a confirmation, from a browser carrying `session_cookie` (or none).
	async fn confirmation_callback(h: &Harness, state: &str, session_cookie: Option<&str>) -> (StatusCode, axum::http::HeaderMap) {
		let cookie = match session_cookie {
			Some(session) => format!("{}; invest_session={session}; invest_csrf={CSRF}", sign_in_cookie(state)),
			None => sign_in_cookie(state),
		};
		let callback = axum::http::Request::builder()
			.uri(format!("/cabinet/auth/callback?code=the-code&state={state}"))
			.header(header::COOKIE, cookie)
			.body(axum::body::Body::empty())
			.unwrap();
		let (status, _, headers) = h.send(callback).await;
		(status, headers)
	}

	async fn take_proof(h: &Harness, signed: &Signed) -> Option<String> {
		let session = h.state.sessions.resolve(&signed.session, now_secs()).await.unwrap();
		h.state.sessions.take_proof(&signed.session, &session, now_secs()).await.unwrap()
	}

	#[tokio::test]
	async fn a_confirmation_asks_concierge_for_a_fresh_sign_in() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(MANAGER).await;
		let (status, _, headers) = h
			.send(request("GET", &format!("/cabinet/api/auth/reauth?return_to={FEES_PAGE}"), Some(&signed), None, false))
			.await;
		assert_eq!(status, StatusCode::FOUND);
		let authorize = location(&headers);
		assert!(authorize.starts_with("https://concierge.test/api/auth/authorize?"), "{authorize}");
		assert_eq!(query_param(&authorize, "max_age"), "0");
		assert_eq!(query_param(&authorize, "client_id"), "invest");
		assert_eq!(
			query_param(&authorize, "redirect_uri"),
			"http%3A%2F%2Finvest.test%2Fcabinet%2Fauth%2Fcallback",
			"the one registered callback"
		);
		assert!(!sign_in_state(&headers).is_empty());
		let (_, _, login) = h.send(request("GET", "/cabinet/api/auth/login", None, None, false)).await;
		assert!(!location(&login).contains("max_age"), "an ordinary sign-in stays silent");
	}

	#[tokio::test]
	async fn a_confirmation_needs_a_session_and_a_page_inside_the_cabinet() {
		let Some(h) = Harness::new(None).await else { return };
		let (status, _, headers) = h.send(request("GET", &format!("/cabinet/api/auth/reauth?return_to={FEES_PAGE}"), None, None, false)).await;
		assert_eq!(
			(status, location(&headers)),
			(StatusCode::SEE_OTHER, format!("{FEES_PAGE}?auth_error=session_ended")),
			"the page offers the sign-in"
		);
		assert!(set_cookies(&headers).is_empty(), "nothing is started");
		let signed = h.sign_in(MANAGER).await;
		let (status, _, headers) = h
			.send(request("GET", "/cabinet/api/auth/reauth?return_to=https://evil.test/cabinet", Some(&signed), None, false))
			.await;
		assert_eq!((status, location(&headers).as_str()), (StatusCode::SEE_OTHER, "/cabinet?auth_error=bad_return"));
		assert!(set_cookies(&headers).is_empty());
	}

	/// The round trip: the token concierge issues is kept beside the session, not in its place,
	/// and it is used once.
	#[tokio::test]
	async fn a_confirmation_keeps_a_proof_beside_the_session_for_one_use() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(MANAGER).await;
		let state = start_confirmation(&h, &signed).await;
		h.concierge.confirm_as(USER, Some(now_secs()));

		let (status, headers) = confirmation_callback(&h, &state, Some(&signed.session)).await;

		assert_eq!(status, StatusCode::SEE_OTHER);
		assert_eq!(location(&headers), FEES_PAGE);
		let cookies = set_cookies(&headers);
		assert!(spent_sign_in(&headers), "the sign-in cookie is spent");
		assert!(!cookies.contains_key("invest_session") && !cookies.contains_key("invest_csrf"), "the session's cookies stay");
		assert_eq!(h.session_rows(&signed.session).await, 1);
		let session = h.state.sessions.resolve(&signed.session, now_secs()).await.unwrap();
		assert_eq!(session.access_token, crate::routes::test_support::ACCESS_TOKEN, "the session's own token is untouched");
		let proof = take_proof(&h, &signed).await.expect("the confirmation is kept");
		assert!(proof.ends_with(".exchanged-1"), "{proof}");
		assert_eq!(take_proof(&h, &signed).await, None, "used once");
	}

	/// A confirmation dies with its session: closing the session drops the proof.
	#[tokio::test]
	async fn a_proof_ends_with_its_session() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(MANAGER).await;
		h.confirm(&signed).await;
		let key = crate::session::SessionKey::of_cookie(&signed.session).unwrap();
		let proofs = || {
			sqlx::query_scalar::<_, i64>("SELECT count(*) FROM cabinet.reauth_proofs WHERE session_hash = $1")
				.bind(key.as_bytes())
				.fetch_one(h.state.sessions.pool())
		};
		assert_eq!(proofs().await.unwrap(), 1);
		h.state.sessions.close(&key).await.unwrap();
		assert_eq!(proofs().await.unwrap(), 0);
	}

	/// concierge answered without making the person sign in again — no `auth_time`, or an old
	/// one — so nothing shows the request is theirs right now: nothing is kept.
	#[tokio::test]
	async fn a_confirmation_without_a_fresh_sign_in_is_not_kept() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(MANAGER).await;
		for auth_time in [None, Some(now_secs() - 600), Some(now_secs() - 110), Some(now_secs() + 120)] {
			let state = start_confirmation(&h, &signed).await;
			h.concierge.confirm_as(USER, auth_time);
			let (status, headers) = confirmation_callback(&h, &state, Some(&signed.session)).await;
			assert_eq!(
				(status, location(&headers)),
				(StatusCode::SEE_OTHER, format!("{FEES_PAGE}?auth_error=not_confirmed")),
				"{auth_time:?}"
			);
			assert_eq!(take_proof(&h, &signed).await, None, "{auth_time:?}");
		}
		assert_eq!(h.session_rows(&signed.session).await, 1, "the session itself is fine");
	}

	#[tokio::test]
	async fn a_confirmation_by_another_account_is_not_kept() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(MANAGER).await;
		let state = start_confirmation(&h, &signed).await;
		h.concierge.confirm_as(uuid::Uuid::from_u128(0xbad), Some(now_secs()));
		let (_, headers) = confirmation_callback(&h, &state, Some(&signed.session)).await;
		assert_eq!(location(&headers), format!("{FEES_PAGE}?auth_error=other_account"));
		assert_eq!(take_proof(&h, &signed).await, None);
	}

	/// A confirmation belongs to the session that started it: a browser without that session
	/// (another one, or one signed out meanwhile) never presents its code.
	#[tokio::test]
	async fn a_confirmation_in_another_session_never_presents_its_code() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(MANAGER).await;
		let other = h.sign_in(MANAGER).await;
		for cookie in [None, Some(other.session.as_str())] {
			let state = start_confirmation(&h, &signed).await;
			let (_, headers) = confirmation_callback(&h, &state, cookie).await;
			assert_eq!(location(&headers), format!("{FEES_PAGE}?auth_error=session_ended"), "{cookie:?}");
			assert!(!set_cookies(&headers).contains_key("invest_session"));
		}
		assert_eq!(h.concierge.exchanges(), 0, "the code was never presented");
		assert_eq!(take_proof(&h, &other).await, None);
	}

	/// concierge answers a dismissed (or too late) confirmation with `access_denied`. For a
	/// confirmation that reads "not confirmed"; for an ordinary sign-in it stays a refusal.
	#[tokio::test]
	async fn a_dismissed_confirmation_reads_not_confirmed_not_denied() {
		let Some(h) = Harness::new(None).await else { return };
		let signed = h.sign_in(MANAGER).await;
		let dismissed = |state: &str| {
			axum::http::Request::builder()
				.uri(format!("/cabinet/auth/callback?error=access_denied&state={state}"))
				.header(header::COOKIE, format!("{}; {}", sign_in_cookie(state), signed.cookie))
				.body(axum::body::Body::empty())
				.unwrap()
		};

		let state = start_confirmation(&h, &signed).await;
		let (_, _, headers) = h.send(dismissed(&state)).await;
		assert_eq!(location(&headers), format!("{FEES_PAGE}?auth_error=not_confirmed"));
		assert!(h.state.sessions.redeem(&state, now_secs()).await.unwrap().is_none(), "the confirmation is spent");
		assert_eq!(h.session_rows(&signed.session).await, 1, "the session stays");
		assert_eq!(take_proof(&h, &signed).await, None);

		let (_, _, headers) = h.send(request("GET", "/cabinet/api/auth/login", None, None, false)).await;
		let (_, _, headers) = h.send(dismissed(&sign_in_state(&headers))).await;
		assert_eq!(location(&headers), "/cabinet?auth_error=denied");
		assert_eq!(h.concierge.exchanges(), 0);
	}
}
