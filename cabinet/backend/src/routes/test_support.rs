//! What every route test stands up: a real Postgres for the session store (one database per
//! test binary, migrated once), a fake concierge behind the [`IdentityPlane`] port, and a
//! stub invest-core the calling module serves over real gRPC.
//!
//! A missing `DATABASE_URL` skips a suite locally and fails it under `CI=true` — a green
//! run that touched no database is what CI exists to catch.

// Stubs answer `tonic::Status`, a large error type tonic mandates.
#![allow(clippy::result_large_err)]

use std::{
	collections::HashMap,
	net::SocketAddr,
	sync::{Arc, Mutex},
	time::Duration,
};

use async_trait::async_trait;
use axum::{
	Router,
	body::Body,
	http::{Request, StatusCode, header},
};
use evconcierge_client::{
	ClientTokens, ConciergeError, Me, PkceVerifier,
	proto::{NotificationSettings, TopicSubscription},
};
use serde_json::Value;
use sqlx::{AssertSqlSafe, Connection, PgConnection, PgPool, postgres::PgPoolOptions};
use tokio::{
	net::TcpListener,
	sync::{OnceCell, Semaphore},
};
use tokio_stream::wrappers::TcpListenerStream;
use tonic::Code;
use tower::ServiceExt;
use uuid::Uuid;

use crate::{
	analytics::Analytics,
	concierge::IdentityPlane,
	config::AppConfig,
	cookies::CookieNames,
	db,
	notifications::{NoProductChannels, ScopeInbox},
	now_secs,
	routes::router,
	session::{Sessions, sign_in_tag},
	state::{AppState, Grpc},
};

/// The cabinet's origin in every test, as production configures its own.
pub const ORIGIN: &str = "http://invest.test";
/// The access token a seeded session holds; the stub invest-core accepts nothing else.
pub const ACCESS_TOKEN: &str = "invest-access-token";
pub const CSRF: &str = "csrf-token-value";
/// The signed-in user of a seeded session.
pub const USER: Uuid = Uuid::from_u128(0x0a1b_2c3d_4e5f_4a6b_8c7d_9e0f_1a2b_3c4d);
pub const INVESTOR: &[&str] = &["invest:self:invest"];
pub const MANAGER: &[&str] = &["invest:self:invest", "invest:allocation:manage", "invest:valuation:post"];
const SIGN_IN_PREFIX: &str = "invest_sign_in_";

/// State whose every dependency is a black hole and dialled only when a handler asks: the
/// probe tests' proof that the probe never asks.
pub fn unreachable_state() -> AppState {
	const BLACK_HOLE: &str = "http://127.0.0.1:1";
	const NO_DATABASE: &str = "postgres://postgres@127.0.0.1:1/none";
	let pool = PgPoolOptions::new()
		.acquire_timeout(Duration::from_secs(1))
		.connect_lazy(NO_DATABASE)
		.expect("a lazy pool over a well-formed URL");
	state(BLACK_HOLE, pool, Arc::new(FakeConcierge::default()), NO_DATABASE)
}
/// How the fake answers `RefreshClientToken`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Refresh {
	#[default]
	Rotate,
	Refuse,
	Unavailable,
}
/// How [`USER`] stands in invest's scope, for the notification settings.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Standing {
	#[default]
	Member,
	Stranger,
	ScopeClosed,
}
/// concierge as the BFF sees it through [`IdentityPlane`]. Every token it issues belongs to
/// [`USER`]; access tokens are numbered so a rotation is visible.
#[derive(Default)]
pub struct FakeConcierge(Mutex<Fake>);
impl FakeConcierge {
	fn with<T>(&self, f: impl FnOnce(&mut Fake) -> T) -> T {
		f(&mut self.0.lock().expect("the fake's lock is never poisoned"))
	}

	pub fn grant(&self, permissions: &[&str]) {
		self.with(|f| f.permissions = permissions.iter().map(|p| (*p).to_owned()).collect());
	}

	pub fn on_refresh(&self, refresh: Refresh) {
		self.with(|f| f.refresh = refresh);
	}

	/// A "revoke all" at concierge: `GetMe` now reports `version`.
	pub fn revoke_to(&self, version: u64) {
		self.with(|f| f.token_version = version);
	}

	/// Refreshes wait from now on for a permit of the gate answered.
	pub fn hold_refreshes(&self) -> Arc<Semaphore> {
		let gate = Arc::new(Semaphore::new(0));
		self.with(|f| f.refresh_gate = Some(gate.clone()));
		gate
	}

	/// `GetMe` waits from now on for a permit of the gate answered.
	pub fn hold_me(&self) -> Arc<Semaphore> {
		let gate = Arc::new(Semaphore::new(0));
		self.with(|f| f.me_gate = Some(gate.clone()));
		gate
	}

	pub fn refresh_ttl(&self, secs: i64) {
		self.with(|f| f.refresh_ttl = Some(secs));
	}

	pub fn stall_me(&self) {
		self.with(|f| f.me_stalled = true);
	}

	pub fn refuse_me(&self) {
		self.with(|f| f.me_refused = true);
	}

	/// The next exchanges issue a JWT-shaped token for `user` stating `auth_time` (or no
	/// `auth_time` at all), as concierge does for a confirmed sign-in.
	pub fn confirm_as(&self, user: Uuid, auth_time: Option<i64>) {
		self.with(|f| f.confirmation = Some((user, auth_time)));
	}

	/// The notification settings stop answering, and nothing else does.
	pub fn lose_inbox(&self) {
		self.with(|f| f.inbox_lost = true);
	}

	pub fn stand(&self, standing: Standing) {
		self.with(|f| f.standing = standing);
	}

	pub fn expect_challenge(&self, challenge: &str) {
		self.with(|f| f.challenge = Some(challenge.to_owned()));
	}

	pub fn exchanges(&self) -> usize {
		self.with(|f| f.exchanges)
	}

	pub fn refreshes(&self) -> usize {
		self.with(|f| f.refreshes)
	}

	pub fn me_calls(&self) -> usize {
		self.with(|f| f.me_calls)
	}
}

/// A JWT-shaped token whose payload names `user` and, when given, `auth_time` — what the BFF
/// reads of a confirmed sign-in. The signature part is `tag`, so two tokens differ.
pub fn confirmed_token(user: Uuid, auth_time: Option<i64>, tag: &str) -> String {
	let mut claims = serde_json::json!({ "sub": user.to_string(), "aud": "invest" });
	if let Some(at) = auth_time {
		claims["auth_time"] = at.into();
	}
	format!("h.{}.{tag}", base64url(claims.to_string().as_bytes()))
}
/// This binary's database, provisioned once: `<DATABASE_URL's database>_cabinet`, dropped
/// and re-created at the start of each run, then migrated. `None` (a skip) when
/// `DATABASE_URL` is unset locally; a panic under CI.
pub async fn database_url() -> Option<String> {
	let Some(base) = std::env::var("DATABASE_URL").ok().filter(|s| !s.is_empty()) else {
		assert!(!ci(), "DATABASE_URL is required in CI — run `nix run .#db` and export it (or unset CI to skip locally)");
		eprintln!("DATABASE_URL unset — skipping a cabinet suite");
		return None;
	};
	// A tokio `OnceCell` can await inside `get_or_init` and is runtime-agnostic: each
	// `#[tokio::test]` runs on its own runtime, and they all share this cell. Only the URL
	// is shared — a pool belongs to the runtime it was opened on.
	static URL: OnceCell<String> = OnceCell::const_new();
	Some(URL.get_or_init(|| provision(base)).await.clone())
}
/// Serve a stub invest-core on an ephemeral port, handing tonic the listener already held
/// so a sibling test cannot be given the same port.
pub async fn serve_core(router: tonic::transport::server::Router) -> SocketAddr {
	serve(|listener| async move { router.serve_with_incoming(TcpListenerStream::new(listener)).await.expect("the stub invest-core serves") }).await
}
/// Serve a stub of an HTTP service on an ephemeral port.
pub async fn serve_http(router: Router) -> SocketAddr {
	serve(|listener| async move { axum::serve(listener, router).await.expect("the stub serves") }).await
}
pub struct Harness {
	pub app: Router,
	pub state: AppState,
	pub concierge: Arc<FakeConcierge>,
}
impl Harness {
	/// The real router over a real `AppState`: Postgres, the fake concierge, and invest-core
	/// at `core` (a stub, or a black hole for suites that never reach it). `None` when the
	/// suite is skipped.
	pub async fn new(core: Option<SocketAddr>) -> Option<Self> {
		let url = database_url().await?;
		let pool = PgPoolOptions::new().max_connections(4).connect(&url).await.expect("connect to the test database");
		let concierge = Arc::new(FakeConcierge::default());
		let core = core.map_or_else(|| "http://127.0.0.1:1".to_owned(), |addr| format!("http://{addr}"));
		let state = state(&core, pool, concierge.clone(), &url);
		Some(Self {
			app: router(state.clone()),
			state,
			concierge,
		})
	}

	/// The same harness reading analytics at `addr`.
	pub fn with_analytics(mut self, addr: SocketAddr) -> Self {
		self.state.analytics = Arc::new(Analytics::from_base_url(Some(&format!("http://{addr}"))).expect("a well-formed URL"));
		self.app = router(self.state.clone());
		self
	}

	/// A session for [`USER`] holding `permissions`, opened as the callback would. Its
	/// cookie header carries the session and the CSRF cookie [`CSRF`].
	pub async fn sign_in(&self, permissions: &[&str]) -> Signed {
		self.sign_in_with(permissions, now_secs() + 300).await
	}

	/// [`Self::sign_in`] with the access token expiring at `access_expires_at`.
	pub async fn sign_in_with(&self, permissions: &[&str], access_expires_at: i64) -> Signed {
		self.concierge.grant(permissions);
		let tokens = ClientTokens {
			user_id: USER,
			access_token: ACCESS_TOKEN.into(),
			access_expires_at,
			refresh_token: format!("refresh-{}", Uuid::new_v4()),
			refresh_expires_at: now_secs() + 86_400,
		};
		let opened = self.state.sessions.open(&tokens, now_secs()).await.expect("open a session");
		Signed {
			cookie: format!("invest_session={}; invest_csrf={CSRF}", opened.cookie),
			session: opened.cookie,
		}
	}

	/// Keep a sign-in [`USER`] confirmed just now as `signed`'s proof, as the callback of a
	/// confirmation does. Answers the token kept.
	pub async fn confirm(&self, signed: &Signed) -> String {
		let token = confirmed_token(USER, Some(now_secs()), &format!("proof-{}", Uuid::new_v4()));
		let tokens = ClientTokens {
			access_token: token.clone(),
			..issued(String::new())
		};
		self.state.sessions.keep_proof(&signed.session, &tokens, now_secs()).await.expect("keep the confirmation");
		token
	}

	/// Send a request through the router; the status, the JSON body (`Null` when there is
	/// none) and the response headers.
	pub async fn send(&self, request: Request<Body>) -> (StatusCode, Value, axum::http::HeaderMap) {
		let response = self.app.clone().oneshot(request).await.expect("the router responds");
		let status = response.status();
		let headers = response.headers().clone();
		let bytes = axum::body::to_bytes(response.into_body(), 1 << 20).await.expect("read the body");
		(status, serde_json::from_slice(&bytes).unwrap_or(Value::Null), headers)
	}

	/// How many session rows the store holds for the given cookie (0 or 1).
	pub async fn session_rows(&self, cookie: &str) -> i64 {
		let key = crate::session::SessionKey::of_cookie(cookie).expect("a session-shaped cookie");
		sqlx::query_scalar("SELECT count(*) FROM cabinet.sessions WHERE id_hash = $1")
			.bind(key.as_bytes())
			.fetch_one(self.state.sessions.pool())
			.await
			.expect("count the session's rows")
	}
}

pub struct Signed {
	/// The `Cookie` header a browser with this session sends.
	pub cookie: String,
	/// The session cookie's value alone.
	pub session: String,
}
/// A request as the cabinet's page sends it: the session cookie, its `Origin`, and — for a
/// mutation — the CSRF header matching the cookie.
pub fn request(method: &str, uri: &str, signed: Option<&Signed>, body: Option<&str>, csrf: bool) -> Request<Body> {
	let mut builder = Request::builder().method(method).uri(uri).header(header::ORIGIN, ORIGIN);
	if let Some(signed) = signed {
		builder = builder.header(header::COOKIE, &signed.cookie);
	}
	if csrf {
		builder = builder.header("x-ev-csrf", CSRF);
	}
	match body {
		Some(json) => builder.header(header::CONTENT_TYPE, "application/json").body(Body::from(json.to_owned())),
		None => builder.body(Body::empty()),
	}
	.expect("build the request")
}
/// The `authorization` bearer the stub invest-core accepts — a seeded session's token.
pub fn bearer_ok<T>(request: &tonic::Request<T>) -> bool {
	request.metadata().get("authorization").and_then(|v| v.to_str().ok()) == Some(&format!("Bearer {ACCESS_TOKEN}"))
}
/// Every `Set-Cookie` of a response, by name.
pub fn set_cookies(headers: &axum::http::HeaderMap) -> HashMap<String, String> {
	headers
		.get_all(header::SET_COOKIE)
		.iter()
		.filter_map(|v| v.to_str().ok())
		.filter_map(|c| c.split(';').next()?.split_once('=').map(|(n, v)| (n.to_owned(), v.to_owned())))
		.collect()
}
/// The `state` a started sign-in put in the browser's cookie.
pub fn sign_in_state(headers: &axum::http::HeaderMap) -> String {
	let started = |(name, state): (String, String)| (name.starts_with(SIGN_IN_PREFIX) && !state.is_empty()).then_some(state);
	set_cookies(headers).into_iter().find_map(started).expect("a sign-in cookie")
}
/// The cookie a browser carries for the sign-in of `state`, as its `Cookie` header has it.
pub fn sign_in_cookie(state: &str) -> String {
	format!("{SIGN_IN_PREFIX}{}={state}", sign_in_tag(state))
}
/// Whether the response dropped a sign-in cookie.
pub fn spent_sign_in(headers: &axum::http::HeaderMap) -> bool {
	set_cookies(headers).iter().any(|(name, value)| name.starts_with(SIGN_IN_PREFIX) && value.is_empty())
}
/// Run a stub on a listener of its own for as long as the test's runtime lives.
async fn serve<F: Future<Output = ()> + Send + 'static>(stub: impl FnOnce(TcpListener) -> F) -> SocketAddr {
	let listener = TcpListener::bind("127.0.0.1:0").await.expect("claim an ephemeral port");
	let addr = listener.local_addr().expect("the listener has an address");
	tokio::spawn(stub(listener));
	addr
}
fn env(core: &str, database_url: &str) -> impl Fn(&str) -> Option<String> {
	let (core, database_url) = (core.to_owned(), database_url.to_owned());
	move |var: &str| -> Option<String> {
		Some(match var {
			"DATABASE_URL" => database_url.clone(),
			"INVEST_CORE_GRPC_ADDR" => core.clone(),
			"CONCIERGE_GRPC_ADDR" => "http://127.0.0.1:1".into(),
			"CONCIERGE_CLIENT_SECRET" => "test-secret".into(),
			"CONCIERGE_PUBLIC_ORIGIN" => "https://concierge.test".into(),
			"CABINET_PUBLIC_ORIGIN" => ORIGIN.into(),
			"APP_ENV" => "development".into(),
			_ => return None,
		})
	}
}

fn state(core: &str, pool: PgPool, concierge: Arc<FakeConcierge>, database_url: &str) -> AppState {
	let config = AppConfig::from_source(env(core, database_url)).expect("the test env loads");
	AppState {
		cookies: Arc::new(CookieNames::new(config.cookie_secure())),
		sessions: Arc::new(Sessions::new(pool, concierge.clone())),
		inbox: concierge,
		channels: Arc::new(NoProductChannels),
		grpc: Grpc::connect_lazy(core).expect("build the lazy channel"),
		analytics: Arc::new(Analytics::from_base_url(config.analytics_base_url.as_deref()).expect("the test env names no analytics")),
		config: Arc::new(config),
	}
}

// ── the fake concierge ──────────────────────────────────────────────────────────

#[derive(Default)]
struct Fake {
	permissions: Vec<String>,
	refresh: Refresh,
	me_refused: bool,
	/// The `token_version` `GetMe` reports: the account's revoke generation now.
	token_version: u64,
	/// The challenge the authorize URL carried; an exchange whose verifier does not answer
	/// it is refused, as concierge does.
	challenge: Option<String>,
	/// How the next exchanges answer a confirmation (`max_age=0`): whose token, and the
	/// `auth_time` in it. `None` issues the opaque tokens of an ordinary sign-in.
	confirmation: Option<(Uuid, Option<i64>)>,
	/// While set, a refresh is counted and then waits here for a permit: concierge being slow.
	refresh_gate: Option<Arc<Semaphore>>,
	/// How long the refresh tokens a refresh issues live; a day when unset.
	refresh_ttl: Option<i64>,
	/// The same for `GetMe`.
	me_gate: Option<Arc<Semaphore>>,
	/// `GetMe` answers nothing at all: concierge being slower than anyone waits.
	me_stalled: bool,
	inbox_lost: bool,
	standing: Standing,
	/// The topics [`USER`] switched, over [`inbox_topics`].
	topics: HashMap<String, (bool, bool)>,
	exchanges: usize,
	refreshes: usize,
	me_calls: usize,
}

fn issued(access_token: String) -> ClientTokens {
	ClientTokens {
		user_id: USER,
		access_token,
		access_expires_at: now_secs() + 300,
		refresh_token: format!("refresh-{}", Uuid::new_v4()),
		refresh_expires_at: now_secs() + 86_400,
	}
}

#[async_trait]
impl IdentityPlane for FakeConcierge {
	async fn exchange_code(&self, code: &str, _redirect_uri: &str, verifier: &PkceVerifier) -> Result<ClientTokens, ConciergeError> {
		let n = self.with(|f| {
			f.exchanges += 1;
			match &f.challenge {
				Some(expected) if *expected != verifier.challenge() => Err(ConciergeError::Rejected {
					code: Code::InvalidArgument,
					message: "code_verifier does not match".into(),
				}),
				_ => Ok(f.exchanges),
			}
		})?;
		match code {
			"spent" => return Err(ConciergeError::Refused { code: Code::Unauthenticated }),
			"no-access" => return Err(ConciergeError::Refused { code: Code::PermissionDenied }),
			"stalled" => std::future::pending().await,
			"down" => return Err(ConciergeError::Unavailable("tcp connect error: 10.0.0.5:55670".into())),
			"broken" => return Err(ConciergeError::InvalidResponse("a user id that is not a UUID".into())),
			_ => {}
		}
		if let Some((user, auth_time)) = self.with(|f| f.confirmation) {
			return Ok(ClientTokens {
				user_id: user,
				..issued(confirmed_token(user, auth_time, &format!("exchanged-{n}")))
			});
		}
		Ok(issued(format!("{ACCESS_TOKEN}-exchanged-{n}")))
	}

	async fn refresh(&self, _refresh_token: &str) -> Result<ClientTokens, ConciergeError> {
		let (refresh, n, gate, ttl) = self.with(|f| {
			f.refreshes += 1;
			(f.refresh, f.refreshes, f.refresh_gate.clone(), f.refresh_ttl.unwrap_or(86_400))
		});
		if let Some(gate) = gate {
			gate.acquire().await.expect("the gate is never closed").forget();
		}
		match refresh {
			Refresh::Rotate => Ok(ClientTokens {
				refresh_expires_at: now_secs() + ttl,
				..issued(format!("{ACCESS_TOKEN}-rotated-{n}"))
			}),
			Refresh::Refuse => Err(ConciergeError::Refused { code: Code::Unauthenticated }),
			Refresh::Unavailable => Err(ConciergeError::Unavailable("concierge is down".into())),
		}
	}

	async fn me(&self, _access_token: &str) -> Result<Me, ConciergeError> {
		if self.with(|f| f.me_stalled) {
			std::future::pending::<()>().await;
		}
		let gate = self.with(|f| {
			f.me_calls += 1;
			f.me_gate.clone()
		});
		if let Some(gate) = gate {
			gate.acquire().await.expect("the gate is never closed").forget();
		}
		self.with(|f| {
			if f.me_refused {
				return Err(ConciergeError::Refused { code: Code::Unauthenticated });
			}
			Ok(Me {
				user_id: USER,
				email: "investor@example.test".into(),
				email_verified: true,
				username: String::new(),
				preferred_name: String::new(),
				status: "active".into(),
				token_version: f.token_version,
				permissions: f.permissions.clone(),
			})
		})
	}
}

/// What invest publishes, before the user touched it.
fn inbox_topics() -> [TopicSubscription; 2] {
	[
		TopicSubscription {
			topic: "invest:fund:quy-nhon".into(),
			label: "Quy Nhon".into(),
			..Default::default()
		},
		TopicSubscription {
			topic: "invest:fee-terms".into(),
			label: "Fee terms".into(),
			subscribed: true,
			email_enabled: true,
			required: true,
			required_reason: "the notice period".into(),
			..Default::default()
		},
	]
}

fn scope_closed() -> ConciergeError {
	ConciergeError::Rejected {
		code: Code::FailedPrecondition,
		message: "the scope is closed".into(),
	}
}

#[async_trait]
impl ScopeInbox for FakeConcierge {
	async fn settings(&self, user: Uuid) -> Result<NotificationSettings, ConciergeError> {
		assert_eq!(user, USER, "the session's own user");
		self.with(|f| {
			if f.inbox_lost {
				return Err(ConciergeError::Unavailable("concierge is down".into()));
			}
			match f.standing {
				Standing::Member => {}
				Standing::Stranger => return Ok(NotificationSettings::default()),
				Standing::ScopeClosed => return Err(scope_closed()),
			}
			let mut topics = inbox_topics();
			for topic in &mut topics {
				if let Some((subscribed, email_enabled)) = f.topics.get(&topic.topic) {
					(topic.subscribed, topic.email_enabled) = (*subscribed, *email_enabled);
				}
			}
			Ok(NotificationSettings {
				in_app_enabled: true,
				email_enabled: false,
				email: "investor@example.test".into(),
				email_verified: true,
				topics: topics.into(),
			})
		})
	}

	async fn set_topic(&self, access_token: &str, topic: &str, subscribed: bool, email_enabled: bool) -> Result<NotificationSettings, ConciergeError> {
		assert_eq!(access_token, ACCESS_TOKEN);
		let rejected = |code, message: &str| Err(ConciergeError::Rejected { code, message: message.into() });
		match self.with(|f| f.standing) {
			Standing::Member => {}
			Standing::Stranger => return rejected(Code::FailedPrecondition, "not an active member of this scope"),
			Standing::ScopeClosed => return Err(scope_closed()),
		}
		match inbox_topics().iter().find(|t| t.topic == topic) {
			None => return rejected(Code::InvalidArgument, "unknown topic"),
			Some(t) if t.required && !(subscribed && email_enabled) => return rejected(Code::FailedPrecondition, "required_topic: the notice period"),
			Some(_) => {}
		}
		self.with(|f| f.topics.insert(topic.to_owned(), (subscribed, email_enabled)));
		self.settings(USER).await
	}
}

fn base64url(bytes: &[u8]) -> String {
	const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
	let mut out = String::new();
	for chunk in bytes.chunks(3) {
		let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
		for i in 0..=chunk.len() {
			out.push(char::from(ALPHABET[(n >> (18 - 6 * i) & 63) as usize]));
		}
	}
	out
}

// ── Postgres ────────────────────────────────────────────────────────────────────

fn ci() -> bool {
	std::env::var("CI").is_ok_and(|v| !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false"))
}

async fn provision(base: String) -> String {
	let (server, name) = base.rsplit_once('/').expect("DATABASE_URL names a database");
	let name = name.split('?').next().unwrap_or(name);
	assert!(
		!name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'),
		"DATABASE_URL must name a plain lowercase database (got {name:?}): it is spliced into DDL"
	);
	let clone = format!("{name}_cabinet");
	let mut admin = PgConnection::connect(&format!("{server}/postgres")).await.expect("connect to the server's postgres database");
	sqlx::query(AssertSqlSafe(format!("DROP DATABASE IF EXISTS {clone} WITH (FORCE)")))
		.execute(&mut admin)
		.await
		.expect("drop the previous run's database");
	sqlx::query(AssertSqlSafe(format!("CREATE DATABASE {clone}")))
		.execute(&mut admin)
		.await
		.expect("create this run's database");
	let url = format!("{server}/{clone}");
	let pool = PgPoolOptions::new().max_connections(1).connect(&url).await.expect("connect to this run's database");
	db::migrate(&pool).await.expect("apply the cabinet migrations");
	pool.close().await;
	url
}

// ── the harness ─────────────────────────────────────────────────────────────────
