//! The rules a session and a sign-in live by, through the real router: what a rotation
//! survives, how long a session lasts, and where every failed sign-in ends.

use std::{sync::Arc, time::Duration};

use axum::{
	body::Body,
	http::{HeaderMap, Request, StatusCode, header},
};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use uuid::Uuid;

use crate::{
	cookies::MAX_SIGN_INS,
	error::CODES,
	now_secs,
	routes::{
		EXPECTED_USER,
		test_support::{Harness, INVESTOR, ORIGIN, Refresh, Signed, USER, database_url, request, set_cookies, sign_in_cookie, sign_in_state, spent_sign_in},
	},
	session::{SESSION_IDLE_SECS, SESSION_MAX_SECS, SessionKey, Sessions},
};

const DAY: i64 = 86_400;
const SESSION: &str = "/cabinet/api/auth/session";
const SUBSCRIBE: &str = r#"{"service":"quy-nhon","amount":"10","idempotency_key":"0f8b6c1e-5b0a-4c59-9d57-0c2f4b1f6f10"}"#;

fn location(headers: &HeaderMap) -> &str {
	headers.get(header::LOCATION).and_then(|v| v.to_str().ok()).expect("a Location")
}

/// The `Max-Age` a response gave the cookie `name`.
fn max_age(headers: &HeaderMap, name: &str) -> Option<i64> {
	let line = headers
		.get_all(header::SET_COOKIE)
		.iter()
		.filter_map(|v| v.to_str().ok())
		.find(|line| line.starts_with(&format!("{name}=")))?;
	line.split("; ").find_map(|part| part.strip_prefix("Max-Age="))?.parse().ok()
}

fn near(actual: i64, expected: i64) -> bool {
	(actual - expected).abs() <= 5
}

async fn expires_at(h: &Harness, signed: &Signed) -> i64 {
	sqlx::query_scalar("SELECT expires_at FROM cabinet.sessions WHERE id_hash = $1")
		.bind(SessionKey::of_cookie(&signed.session).unwrap().as_bytes())
		.fetch_one(h.state.sessions.pool())
		.await
		.unwrap()
}

/// Move a session's sign-in `secs` into the past.
async fn opened_ago(h: &Harness, signed: &Signed, secs: i64) {
	sqlx::query("UPDATE cabinet.sessions SET created_at = created_at - $2 WHERE id_hash = $1")
		.bind(SessionKey::of_cookie(&signed.session).unwrap().as_bytes())
		.bind(secs)
		.execute(h.state.sessions.pool())
		.await
		.unwrap();
}

async fn login(h: &Harness, query: &str, cookie: Option<&str>) -> (StatusCode, HeaderMap) {
	let mut builder = Request::builder().uri(format!("/cabinet/api/auth/login{query}"));
	if let Some(cookie) = cookie {
		builder = builder.header(header::COOKIE, cookie);
	}
	let (status, _, headers) = h.send(builder.body(Body::empty()).unwrap()).await;
	(status, headers)
}

async fn callback(h: &Harness, query: &str, cookie: &str) -> (StatusCode, HeaderMap) {
	let request = Request::builder()
		.uri(format!("/cabinet/auth/callback{query}"))
		.header(header::COOKIE, cookie)
		.body(Body::empty())
		.unwrap();
	let (status, _, headers) = h.send(request).await;
	(status, headers)
}

// ── a rotation outlives its request ─────────────────────────────────────────

/// Start a request that rotates, and drop it once concierge has been asked.
async fn drop_mid_rotation(h: &Harness, signed: &Signed) {
	let request = h.send(request("GET", SESSION, Some(signed), None, false));
	let asked = async {
		while h.concierge.refreshes() == 0 {
			tokio::time::sleep(Duration::from_millis(5)).await;
		}
	};
	tokio::select! {
		_ = request => panic!("the request ended before concierge answered"),
		() = asked => {}
	}
}

/// concierge has spent the old refresh token by the time it answers: a pair lost with the
/// request would end the session at the next rotation.
#[tokio::test]
async fn a_rotation_is_stored_though_its_request_was_dropped() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
	let gate = h.concierge.hold_refreshes();
	drop_mid_rotation(&h, &signed).await;
	gate.add_permits(1);

	// In line behind the abandoned rotation, not a second one beside it.
	let session = h.state.sessions.resolve(&signed.session, now_secs()).await.unwrap();

	assert!(session.access_token.ends_with("-rotated-1"), "{}", session.access_token);
	assert_eq!(h.concierge.refreshes(), 1, "the refresh token was presented once");
}

#[tokio::test]
async fn a_shutdown_waits_for_a_rotation_nobody_waits_for() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
	let gate = h.concierge.hold_refreshes();
	drop_mid_rotation(&h, &signed).await;

	let release = async {
		tokio::time::sleep(Duration::from_millis(50)).await;
		gate.add_permits(1);
	};
	tokio::join!(h.state.sessions.settle(Duration::from_secs(5)), release);

	let access_expires_at: i64 = sqlx::query_scalar("SELECT access_expires_at FROM cabinet.sessions WHERE id_hash = $1")
		.bind(SessionKey::of_cookie(&signed.session).unwrap().as_bytes())
		.fetch_one(h.state.sessions.pool())
		.await
		.unwrap();
	assert!(access_expires_at > now_secs() + 60, "the rotated pair is in the row when the process may exit");
}

/// A fault of the store after concierge has answered: the pair is the only one that works by
/// then, so it is written once the store is back. The fault is a row another transaction
/// holds longer than the store's connections wait.
#[tokio::test]
async fn a_rotated_pair_outlives_a_short_fault_of_the_store() {
	let Some(h) = Harness::new(None).await else { return };
	let Some(url) = database_url().await else { return };
	let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
	let impatient = url.parse::<PgConnectOptions>().unwrap().options([("lock_timeout", "50ms")]);
	let pool = PgPoolOptions::new().max_connections(2).connect_with(impatient).await.unwrap();
	let sessions = Arc::new(Sessions::new(pool, h.concierge.clone()));
	let gate = h.concierge.hold_refreshes();

	let fault = async {
		while h.concierge.refreshes() == 0 {
			tokio::time::sleep(Duration::from_millis(5)).await;
		}
		let mut held = h.state.sessions.pool().begin().await.unwrap();
		sqlx::query("SELECT 1 FROM cabinet.sessions WHERE id_hash = $1 FOR UPDATE")
			.bind(SessionKey::of_cookie(&signed.session).unwrap().as_bytes())
			.execute(&mut *held)
			.await
			.unwrap();
		gate.add_permits(1);
		tokio::time::sleep(Duration::from_millis(600)).await;
		held.rollback().await.unwrap();
	};
	let (session, ()) = tokio::join!(sessions.resolve(&signed.session, now_secs()), fault);

	assert!(session.unwrap().access_token.ends_with("-rotated-1"));
	let next = h.state.sessions.resolve(&signed.session, now_secs()).await.unwrap();
	assert!(next.access_token.ends_with("-rotated-1"), "the row holds the new pair");
	assert_eq!(h.concierge.refreshes(), 1, "the spent token is not presented again");
}

// ── how long a session lasts ────────────────────────────────────────────────

/// Use moves the deadline in the row, and only there: an answer that carried cookies could
/// arrive after another tab's sign-in and put the old ones back.
#[tokio::test]
async fn use_slides_the_session_and_leaves_its_cookies_alone() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
	assert!(near(expires_at(&h, &signed).await, now_secs() + DAY));
	h.concierge.refresh_ttl(SESSION_IDLE_SECS);

	let (_, body, headers) = h.send(request("GET", SESSION, Some(&signed), None, false)).await;

	assert_eq!(body["authenticated"], true);
	assert!(near(expires_at(&h, &signed).await, now_secs() + SESSION_IDLE_SECS));
	assert!(set_cookies(&headers).is_empty());
}

/// The cookies last as long as a session can, so that none ends before its row does.
#[tokio::test]
async fn a_sign_in_hands_out_cookies_for_the_longest_session() {
	let Some(h) = Harness::new(None).await else { return };
	let (_, headers) = login(&h, "", None).await;
	let state = sign_in_state(&headers);
	let (_, headers) = callback(&h, &format!("?code=the-code&state={state}"), &sign_in_cookie(&state)).await;
	for name in ["invest_session", "invest_csrf"] {
		assert_eq!(max_age(&headers, name), Some(SESSION_MAX_SECS), "{name}");
	}
}

/// Another tab signs in while this one's read is under way: the old session is closed, and
/// its late answer must not clear the cookies the browser holds by then.
#[tokio::test]
async fn an_answer_for_a_session_closed_meanwhile_leaves_the_cookies_alone() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in(INVESTOR).await;
	let gate = h.concierge.hold_me();
	let replaced = async {
		while h.concierge.me_calls() == 0 {
			tokio::time::sleep(Duration::from_millis(5)).await;
		}
		h.state.sessions.close(&SessionKey::of_cookie(&signed.session).unwrap()).await.unwrap();
		gate.add_permits(1);
	};
	let ((_, body, headers), ()) = tokio::join!(h.send(request("GET", SESSION, Some(&signed), None, false)), replaced);
	assert_eq!(body["authenticated"], false, "closed while concierge was asked");
	assert!(set_cookies(&headers).is_empty());

	let (_, body, headers) = h.send(request("GET", SESSION, Some(&signed), None, false)).await;
	assert_eq!(body["authenticated"], false, "closed before the read");
	assert!(set_cookies(&headers).is_empty());
}

/// Without the pair no mutation passes, the logout included.
#[tokio::test]
async fn a_session_without_a_usable_csrf_cookie_is_given_one() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in(INVESTOR).await;
	let session = format!("invest_session={}", signed.session);
	let send = |method: &str, uri: &str, cookie: &str, csrf: &str| {
		let builder = Request::builder().method(method).uri(uri).header(header::ORIGIN, ORIGIN);
		h.send(builder.header(header::COOKIE, cookie).header("x-ev-csrf", csrf).body(Body::empty()).unwrap())
	};
	let mut minted = String::new();
	for broken in ["", "; invest_csrf=", "; invest_csrf=a%zz", &format!("; invest_csrf={}", "a".repeat(129))] {
		let (_, _, headers) = send("GET", SESSION, &format!("{session}{broken}"), "").await;
		let cookies = set_cookies(&headers);
		assert_eq!(cookies.len(), 1, "{broken}: the session cookie is not touched");
		assert_eq!(max_age(&headers, "invest_csrf"), Some(SESSION_MAX_SECS), "{broken}");
		assert_ne!(cookies["invest_csrf"], minted, "{broken}: a fresh one");
		minted.clone_from(&cookies["invest_csrf"]);
	}
	let (status, _, _) = send("POST", "/cabinet/api/auth/logout", &format!("{session}; invest_csrf={minted}"), &minted).await;
	assert_eq!(status, StatusCode::NO_CONTENT);

	let (_, _, headers) = send("GET", SESSION, &session, "").await;
	assert!(set_cookies(&headers).is_empty(), "a guest is given none");
}

#[tokio::test]
async fn a_session_never_outlives_what_concierge_allows_nor_its_own_limits() {
	let Some(h) = Harness::new(None).await else { return };
	for (opened, allowed, left) in [(0, 3_600, 3_600), (0, 90 * DAY, SESSION_IDLE_SECS), (28 * DAY, SESSION_IDLE_SECS, SESSION_MAX_SECS - 28 * DAY)] {
		let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
		opened_ago(&h, &signed, opened).await;
		h.concierge.refresh_ttl(allowed);
		h.state.sessions.resolve(&signed.session, now_secs()).await.unwrap();
		assert!(near(expires_at(&h, &signed).await, now_secs() + left), "opened {opened} s ago, concierge allows {allowed} s");
	}
}

/// The two ways a session ends by itself: a week unused, and the thirtieth day. The clock is
/// the argument here, so nothing is asked of concierge.
#[tokio::test]
async fn an_idle_session_and_one_past_its_last_day_are_over() {
	let Some(h) = Harness::new(None).await else { return };
	let tokens = |now: i64| evconcierge_client::ClientTokens {
		user_id: USER,
		access_token: "access".into(),
		access_expires_at: now + 300,
		refresh_token: "refresh".into(),
		refresh_expires_at: now + 90 * DAY,
	};
	let now = now_secs();
	let opened = h.state.sessions.open(&tokens(now), now).await.unwrap();
	assert!(h.state.sessions.resolve(&opened.cookie, now).await.is_ok());
	let idle = h.state.sessions.resolve(&opened.cookie, now + SESSION_IDLE_SECS).await;
	assert!(matches!(idle, Err(crate::session::SessionError::Missing)), "{idle:?}");

	let signed = h.sign_in_with(INVESTOR, now_secs() + 5).await;
	opened_ago(&h, &signed, SESSION_MAX_SECS).await;
	h.concierge.refresh_ttl(SESSION_IDLE_SECS);
	// The rotation finds no time left; whatever it answers, nothing stands after it.
	let _last = h.state.sessions.resolve(&signed.session, now_secs()).await;
	let (_, body, _) = h.send(request("GET", SESSION, Some(&signed), None, false)).await;
	assert_eq!(body["authenticated"], false);
}

// ── sign-ins in flight ──────────────────────────────────────────────────────

/// Two tabs, two sign-ins, one cookie jar: each comes back to its own page, once.
#[tokio::test]
async fn two_sign_ins_in_two_tabs_both_finish() {
	let Some(h) = Harness::new(None).await else { return };
	let (_, first) = login(&h, "?return_to=/cabinet/en/invest", None).await;
	let first = sign_in_state(&first);
	let (_, second) = login(&h, "?return_to=/cabinet/ru/portfolio", Some(&sign_in_cookie(&first))).await;
	assert!(!spent_sign_in(&second), "the first tab's cookie is left alone");
	let second = sign_in_state(&second);
	let jar = format!("{}; {}", sign_in_cookie(&first), sign_in_cookie(&second));

	for (state, page) in [(&second, "/cabinet/ru/portfolio"), (&first, "/cabinet/en/invest")] {
		let (status, headers) = callback(&h, &format!("?code=the-code&state={state}"), &jar).await;
		assert_eq!((status, location(&headers)), (StatusCode::SEE_OTHER, page));
		let cleared: Vec<_> = set_cookies(&headers).into_iter().filter(|(_, value)| value.is_empty()).collect();
		assert_eq!(cleared.len(), 1, "only this sign-in's cookie: {cleared:?}");
		assert!(sign_in_cookie(state).starts_with(&format!("{}=", cleared[0].0)));

		let (_, headers) = callback(&h, &format!("?code=the-code&state={state}"), &jar).await;
		assert_eq!(location(&headers), "/cabinet?auth_error=invalid", "once");
	}
	assert_eq!(h.concierge.exchanges(), 2);
}

#[tokio::test]
async fn an_expired_sign_in_is_refused_before_its_code_is_presented() {
	let Some(h) = Harness::new(None).await else { return };
	let (_, headers) = login(&h, "", None).await;
	assert!(near(max_age(&headers, sign_in_cookie(&sign_in_state(&headers)).split('=').next().unwrap()).unwrap(), 600));
	let state = sign_in_state(&headers);
	let expired = h.state.sessions.redeem(&state, now_secs() + 600).await.unwrap();
	assert!(expired.is_none(), "ten minutes on");
	let (_, headers) = callback(&h, &format!("?code=the-code&state={state}"), &sign_in_cookie(&state)).await;
	assert_eq!(location(&headers), "/cabinet?auth_error=invalid");
	assert_eq!(h.concierge.exchanges(), 0);
}

#[tokio::test]
async fn abandoned_sign_ins_do_not_pile_up_in_the_browser() {
	let Some(h) = Harness::new(None).await else { return };
	let held: Vec<String> = (0..MAX_SIGN_INS).map(|i| sign_in_cookie(&format!("state-{i}"))).collect();
	let (_, headers) = login(&h, "", Some(&held.join("; "))).await;
	let cleared: Vec<_> = set_cookies(&headers).into_iter().filter(|(_, value)| value.is_empty()).map(|(name, _)| name).collect();
	assert_eq!(cleared, [held[0].split('=').next().unwrap()], "the earliest gives way");
	assert!(!sign_in_state(&headers).is_empty(), "and the new one starts");
}

// ── every failed callback ends on a page ────────────────────────────────────

#[tokio::test]
async fn every_callback_error_goes_to_the_page_with_its_code() {
	let Some(h) = Harness::new(None).await else { return };
	for (answer, code) in [
		("error=access_denied", "denied"),
		("error=temporarily_unavailable", "unavailable"),
		("error=server_error&error_description=pg%3A%2F%2Fsecret", "failed"),
		("error=%3Cscript%3E", "failed"),
		("", "invalid"),
		("code=", "invalid"),
		("code=spent", "exchange"),
		("code=no-access", "no_access"),
		("code=down", "unavailable"),
		("code=broken", "internal"),
	] {
		let (_, headers) = login(&h, "?return_to=/cabinet/ru/invest%3Ftab=book", None).await;
		let state = sign_in_state(&headers);
		let (status, headers) = callback(&h, &format!("?{answer}&state={state}"), &sign_in_cookie(&state)).await;
		assert_eq!(
			(status, location(&headers)),
			(StatusCode::SEE_OTHER, format!("/cabinet/ru/invest?auth_error={code}&tab=book").as_str()),
			"{answer}"
		);
		assert!(spent_sign_in(&headers), "{answer}: the cookie is spent");
		assert!(!set_cookies(&headers).contains_key("invest_session"), "{answer}");
		assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
		let (_, headers) = callback(&h, &format!("?code=the-code&state={state}"), &sign_in_cookie(&state)).await;
		assert_eq!(location(&headers), "/cabinet?auth_error=invalid", "{answer}: a sign-in that failed is over");
	}
	for query in ["", "?error=access_denied", "?code=the-code", "?state=a&state=b", "?code=the-code&state=nobodys"] {
		let (status, headers) = callback(&h, query, "").await;
		assert_eq!((status, location(&headers)), (StatusCode::SEE_OTHER, "/cabinet?auth_error=invalid"), "{query}");
	}
}

/// The router's own deadline would answer in JSON and leave the cookie; a person in the middle
/// of a sign-in gets a page.
#[tokio::test]
async fn a_callback_too_slow_ends_on_its_page_too() {
	let Some(h) = Harness::new(None).await else { return };
	let (_, headers) = login(&h, "?return_to=/cabinet/ru/invest", None).await;
	let state = sign_in_state(&headers);
	let (status, headers) = callback(&h, &format!("?code=stalled&state={state}"), &sign_in_cookie(&state)).await;
	assert_eq!((status, location(&headers)), (StatusCode::SEE_OTHER, "/cabinet/ru/invest?auth_error=unavailable"));
	assert!(spent_sign_in(&headers));
}

// ── the login's parameters ──────────────────────────────────────────────────

#[tokio::test]
async fn only_the_account_chooser_is_passed_on_as_a_prompt() {
	let Some(h) = Harness::new(None).await else { return };
	let (status, headers) = login(&h, "?prompt=select_account", None).await;
	assert_eq!(status, StatusCode::FOUND);
	assert!(location(&headers).ends_with("&prompt=select_account"), "{}", location(&headers));
	for ignored in ["", "?prompt=", "?prompt=login", "?prompt=none", "?prompt=SELECT_ACCOUNT", "?prompt=select_account%26max_age%3D0"] {
		let (status, headers) = login(&h, ignored, None).await;
		assert_eq!(status, StatusCode::FOUND, "{ignored}");
		assert!(!location(&headers).contains("prompt"), "{ignored}: {}", location(&headers));
	}
}

/// A sign-in that failed comes back here when the login was its `return_to`: starting over
/// would send the browser round for ever.
#[tokio::test]
async fn a_login_told_of_an_error_starts_nothing() {
	let Some(h) = Harness::new(None).await else { return };
	for (query, page) in [
		("?auth_error=denied&return_to=/cabinet/ru/invest", "/cabinet/ru/invest?auth_error=denied"),
		("?auth_error=provider_taken", "/cabinet?auth_error=provider_taken"),
		("?auth_error=denied&prompt=select_account", "/cabinet?auth_error=denied"),
		("?auth_error=denied&return_to=https://evil.test", "/cabinet?auth_error=denied"),
		("?auth_error=", "/cabinet?auth_error=failed"),
		("?auth_error=%0d%0aSet-Cookie:x", "/cabinet?auth_error=failed"),
		("?auth_error=a&auth_error=b", "/cabinet?auth_error=failed"),
	] {
		let (status, headers) = login(&h, query, None).await;
		assert_eq!((status, location(&headers)), (StatusCode::SEE_OTHER, page), "{query}");
		assert!(set_cookies(&headers).is_empty(), "{query}: no sign-in is started");
	}
}

/// The page a failed sign-in ended on is the page the next one returns to.
#[tokio::test]
async fn a_sign_in_that_succeeds_drops_the_error_of_the_last_one() {
	let Some(h) = Harness::new(None).await else { return };
	let (_, headers) = login(&h, "?return_to=/cabinet/en/invest%3Fauth_error=denied%26tab=book", None).await;
	let state = sign_in_state(&headers);
	let (_, headers) = callback(&h, &format!("?code=the-code&state={state}"), &sign_in_cookie(&state)).await;
	assert_eq!(location(&headers), "/cabinet/en/invest?tab=book");
}

// ── who a page acts for ─────────────────────────────────────────────────────

#[tokio::test]
async fn a_sign_out_from_a_page_of_another_user_is_refused() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in(INVESTOR).await;
	let logout = |user: &str| {
		let mut req = request("POST", "/cabinet/api/auth/logout", Some(&signed), None, true);
		req.headers_mut().insert(EXPECTED_USER, user.parse().unwrap());
		req
	};
	let (status, body, headers) = h.send(logout(&Uuid::from_u128(1).to_string())).await;
	assert_eq!((status, body["code"].as_str()), (StatusCode::CONFLICT, Some("user_mismatch")));
	assert!(set_cookies(&headers).is_empty());
	assert_eq!(h.session_rows(&signed.session).await, 1, "the other user stays signed in");
	assert_eq!(h.send(logout(&USER.to_string())).await.0, StatusCode::NO_CONTENT);
	assert_eq!(h.session_rows(&signed.session).await, 0);
	assert_eq!(h.concierge.me_calls(), 0, "a sign-out asks concierge nothing");
}

// ── every error has a code ──────────────────────────────────────────────────

/// Taking a queued redemption back is for invest-core alone to allow: it is asked (and is a
/// black hole here), though concierge would refuse the caller.
#[tokio::test]
async fn a_redemption_is_cancelled_without_asking_concierge() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in(INVESTOR).await;
	h.concierge.refuse_me();
	let cancel = |csrf| request("POST", "/cabinet/api/funds/redemptions/cancel", Some(&signed), Some(r#"{"redemption_id":"x"}"#), csrf);
	let (_, body, _) = h.send(cancel(true)).await;
	assert_eq!(body["code"], "unavailable", "invest-core was asked");
	assert_eq!(h.concierge.me_calls(), 0);
	assert_eq!(h.session_rows(&signed.session).await, 1);
	assert_eq!(h.send(cancel(false)).await.1["code"], "csrf");
}

/// concierge too slow to vouch for the caller: refused before anything is sent, and well
/// inside the router's deadline.
#[tokio::test]
async fn a_mutation_concierge_does_not_vouch_for_in_time_is_not_sent() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in(INVESTOR).await;
	h.concierge.stall_me();
	let (status, body, _) = h.send(request("POST", "/cabinet/api/funds/subscribe", Some(&signed), Some(SUBSCRIBE), true)).await;
	assert_eq!((status, body["code"].as_str()), (StatusCode::SERVICE_UNAVAILABLE, Some("session_unavailable")));
	assert_eq!(h.session_rows(&signed.session).await, 1, "nobody is signed out by it");
}

#[tokio::test]
async fn an_error_of_the_router_itself_has_a_code_too() {
	let Some(h) = Harness::new(None).await else { return };
	let signed = h.sign_in(INVESTOR).await;
	let huge = format!(r#"{{"service":"{}"}}"#, "a".repeat(3 << 20));
	for (method, uri, body, status, code) in [
		("GET", "/cabinet/api/nowhere", None, 404, "not_found"),
		("GET", "/cabinet/api/funds/subscribe", None, 405, "method_not_allowed"),
		("GET", "/cabinet/api/book?service=x&depth=deep", None, 400, "bad_request"),
		("GET", "/cabinet/api/book/ws?service=x", None, 400, "bad_request"),
		("POST", "/cabinet/api/funds/subscribe", Some(huge.as_str()), 413, "payload_too_large"),
	] {
		let (got, answer, _) = h.send(request(method, uri, Some(&signed), body, true)).await;
		assert_eq!((got.as_u16(), answer["code"].as_str()), (status, Some(code)), "{method} {uri}");
		assert!(answer["error"].is_string() && CODES.contains(&code), "{answer}");
	}
	h.concierge.on_refresh(Refresh::Unavailable);
	let lapsing = h.sign_in_with(INVESTOR, now_secs() + 5).await;
	let (status, answer, _) = h.send(request("GET", SESSION, Some(&lapsing), None, false)).await;
	assert_eq!((status, answer["code"].as_str()), (StatusCode::SERVICE_UNAVAILABLE, Some("session_unavailable")));
}
