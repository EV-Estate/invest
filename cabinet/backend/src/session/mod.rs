//! The cabinet's sign-in and its server-side sessions (S2-13).
//!
//! ```text
//! GET  /cabinet/api/auth/login     state + PKCE verifier → a `cabinet.sign_ins` row (keyed by
//!                                  the state's hash) and the state in an HttpOnly cookie
//!                                  → 302 concierge /api/auth/authorize?client_id=invest&…
//! GET  /cabinet/auth/callback      cookie state = URL state (constant time), the row taken
//!                                  once, ExchangeCode(code, verifier) → a session row, the
//!                                  session + CSRF cookies → 303 return_to
//! *    /cabinet/api/*              the session read by the hash of its cookie; its access
//!                                  token rotated when it is about to lapse, which moves the
//!                                  session's deadline ([`deadline`])
//! POST /cabinet/api/auth/logout    CSRF + Origin; the session closed, the cookies cleared
//! GET  /cabinet/api/auth/reauth    a signed-in browser confirms its sign-in for one owner-level
//!                                  act: a sign-in row bound to the session → 302 concierge
//!                                  authorize with `max_age=0`; the callback keeps the token it
//!                                  brings back as the session's proof (D24(1)), used once
//! ```
//!
//! The browser holds a random session id and nothing else: the database holds its hash and
//! concierge's tokens, which never leave the server, sealed under a key derived from the
//! cookie ([`seal`]) — a database dump alone opens no session. The access token lives
//! fifteen minutes (concierge's access TTL, 900 s).

pub mod claim;
pub mod seal;
pub mod store;

use std::{
	collections::HashMap,
	sync::{Arc, Mutex, PoisonError},
	time::{Duration, Instant},
};

use color_eyre::eyre::{Report, eyre};
use evconcierge_client::{Authorize, ClientTokens, ConciergeError, Me, PkceVerifier, Prompt, random_state};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use tokio::{sync::oneshot, task::JoinSet};
use tracing::Instrument;
use uuid::Uuid;

use self::seal::{TokenKey, Which};
use crate::concierge::IdentityPlane;

/// How long a sign-in may take at concierge, Google and GitHub round trips included.
pub const SIGN_IN_TTL_SECS: i64 = 600;

/// A session unused for this long is over. concierge's window for a relying party's refresh
/// token (`relying_party::REFRESH_TTL_SECS`); the shorter of the two binds.
pub const SESSION_IDLE_SECS: i64 = 7 * 24 * 60 * 60;

/// A session ends this long after the sign-in, however much it is used. concierge's own cap
/// (`relying_party::SESSION_MAX_SECS`); the shorter of the two binds.
pub const SESSION_MAX_SECS: i64 = 30 * 24 * 60 * 60;

/// An access token this close to its expiry is rotated before it is used: invest-core must
/// never be handed one that lapses in flight.
pub const REFRESH_AHEAD_SECS: i64 = 30;

/// How long `GetMe` is trusted for the console's reads: a grant revoked at concierge closes
/// the console at most this much later. invest-core re-checks every act against its own
/// projection, so this bounds a screen, not an action.
pub const ME_TTL: Duration = Duration::from_secs(60);
/// How many book sockets one session may hold open: a terminal, a portfolio, a couple of
/// tabs. Each holds an upstream stream at invest-core (security review F3).
pub const MAX_SOCKETS_PER_SESSION: usize = 4;
/// A replica's lease on a rotation. Longer than a call to concierge (5 s), so it lapses
/// only when its holder is gone.
const ROTATION_LEASE_SECS: i64 = 15;

/// How long a rotated pair is tried again when the store fails to take it. Inside the lease:
/// past that another replica may present the refresh token concierge has already spent.
const ROTATION_STORE_FOR: Duration = Duration::from_secs(12);
const ROTATION_STORE_RETRY: Duration = Duration::from_millis(250);

/// How long a request waits for another replica's rotation before answering 503.
const ROTATION_WAIT: Duration = Duration::from_secs(6);
const ROTATION_POLL: Duration = Duration::from_millis(100);

/// How long after the person confirmed their sign-in concierge takes the token as proof of who
/// asked for an owner-level act (concierge's rule, D24(1)).
const PROOF_WINDOW_SECS: i64 = 120;

/// How much of [`PROOF_WINDOW_SECS`] the BFF leaves for the proof's way through invest-core to
/// concierge: a proof used later than this would be refused there anyway.
const PROOF_MARGIN_SECS: i64 = 20;

/// How far ahead of this clock concierge's `auth_time` may be (concierge's own allowance).
const PROOF_SKEW_SECS: i64 = 30;

type SocketCounts = Arc<Mutex<HashMap<SessionKey, usize>>>;
/// Names a session without being its cookie: the SHA-256 of the cookie's value. A database
/// leak yields hashes, not ids a browser could present.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct SessionKey([u8; 32]);

impl SessionKey {
	/// `None` for a value that cannot be a session id, which then costs no query.
	pub fn of_cookie(value: &str) -> Option<Self> {
		if value.len() != 64 || !value.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
			return None;
		}
		Some(Self(digest(b"invest-cabinet/session/v1/", value)))
	}

	pub(crate) fn as_bytes(&self) -> &[u8] {
		&self.0
	}
}

/// What tells one sign-in's cookie from another's: the start of its state's hash. The name
/// gives nothing of the state away, and two tabs' sign-ins never share one.
pub fn sign_in_tag(state: &str) -> String {
	state_hash(state).iter().take(8).map(|b| format!("{b:02x}")).collect()
}
/// 256 random bits as 64 lowercase hex characters: session ids and CSRF tokens. Inside the
/// frontend's `isSessionId` alphabet and length.
pub fn random_token() -> Result<String, Report> {
	let mut raw = [0u8; 32];
	getrandom::fill(&mut raw).map_err(|e| eyre!("the OS random source failed: {e}"))?;
	Ok(raw.iter().map(|b| format!("{b:02x}")).collect())
}
/// A live session: whose, and an access token good for at least [`REFRESH_AHEAD_SECS`].
pub struct Session {
	pub key: SessionKey,
	pub user_id: Uuid,
	pub access_token: String,
	pub access_expires_at: i64,
}
/// A new session: the cookie values, shown to the browser once.
pub struct Opened {
	pub cookie: String,
	pub csrf: String,
}
/// What the login hands the browser: the state for its cookie, and where to go.
pub struct Begun {
	pub state: String,
	pub authorize_url: String,
}
/// A redeemed sign-in: the verifier to present with the code, and where the user was.
pub struct Pending {
	pub verifier: PkceVerifier,
	pub return_to: String,
	/// The session a confirmed sign-in is for; `None` for an ordinary sign-in.
	pub reauth_for: Option<SessionKey>,
}
/// Why a confirmed sign-in was not kept as the session's proof.
#[derive(Debug, thiserror::Error)]
pub enum ProofError {
	/// The session it was for has ended or expired.
	#[error("the session is gone")]
	SessionGone,
	/// concierge signed in another person than the session's.
	#[error("the confirmation is another user's")]
	OtherUser,
	/// The token does not show a sign-in confirmed just now (no `auth_time`, or an old one):
	/// concierge did not make the person sign in again.
	#[error("the sign-in was not confirmed just now")]
	NotFresh,
	#[error(transparent)]
	Internal(#[from] Report),
}
/// Why a request carries no usable session.
#[derive(Debug, thiserror::Error)]
pub enum SessionError {
	/// No such session, or one past its deadline: sign in.
	#[error("no session")]
	Missing,
	/// concierge refused the session's tokens; the session is closed.
	#[error("the session was refused by concierge")]
	Rejected,
	/// The tokens need concierge and it cannot be reached. Nothing is closed.
	#[error("concierge is unavailable")]
	Unavailable,
	#[error(transparent)]
	Internal(#[from] Report),
}
/// A session's place among its open sockets; given back on drop.
pub struct SocketSlot {
	counts: SocketCounts,
	key: SessionKey,
}
/// Where the sign-in endpoints meet concierge and the `cabinet` tables.
pub struct Sessions {
	pool: PgPool,
	concierge: Arc<dyn IdentityPlane>,
	sockets: SocketCounts,
	/// One rotation per session at a time in this process; across replicas the row's lease.
	rotations: Mutex<HashMap<SessionKey, Arc<tokio::sync::Mutex<()>>>>,
	/// The rotations under way. They are not the request's: see [`Self::resolve`].
	tasks: Mutex<JoinSet<()>>,
	me: Mutex<HashMap<SessionKey, (Instant, Me)>>,
}
impl Sessions {
	pub fn new(pool: PgPool, concierge: Arc<dyn IdentityPlane>) -> Self {
		Self {
			pool,
			concierge,
			rotations: Mutex::default(),
			tasks: Mutex::default(),
			me: Mutex::default(),
			sockets: SocketCounts::default(),
		}
	}

	/// A place for one more socket of this session, or `None` at [`MAX_SOCKETS_PER_SESSION`].
	/// Per replica: the bound is on what one process holds open.
	pub fn claim_socket(&self, key: SessionKey) -> Option<SocketSlot> {
		let mut counts = self.sockets.lock().unwrap_or_else(PoisonError::into_inner);
		let n = counts.entry(key).or_default();
		if *n >= MAX_SOCKETS_PER_SESSION {
			return None;
		}
		*n += 1;
		Some(SocketSlot { counts: self.sockets.clone(), key })
	}

	/// Whether the session still stands — not closed, not past its deadline. A cheap read
	/// for a socket's keepalive; it rotates nothing.
	pub async fn is_live(&self, key: &SessionKey, now: i64) -> Result<bool, Report> {
		Ok(self.standing(key, now).await?.is_some())
	}

	/// Whose session it is, or `None` when it does not stand. Rotates nothing.
	pub async fn standing(&self, key: &SessionKey, now: i64) -> Result<Option<Uuid>, Report> {
		let row = store::get_session(&self.pool, key.as_bytes()).await?.filter(|row| row.expires_at > now);
		Ok(row.map(|row| row.user_id))
	}

	/// Wait for the rotations still under way, for a shutdown: one cut between concierge's
	/// answer and the store loses the pair, and the session with it. What is not done
	/// `within` is dropped.
	pub async fn settle(&self, within: Duration) {
		let mut tasks = std::mem::take(&mut *self.tasks.lock().unwrap_or_else(PoisonError::into_inner));
		let all = async {
			while let Some(ended) = tasks.join_next().await {
				report_task(ended);
			}
		};
		if tokio::time::timeout(within, all).await.is_err() {
			tracing::error!("session rotations were still running at the shutdown deadline; their sessions may be lost");
		}
	}

	/// Run `work` as this store's own task rather than the caller's.
	fn run(&self, work: impl Future<Output = ()> + Send + 'static) {
		let mut tasks = self.tasks.lock().unwrap_or_else(PoisonError::into_inner);
		while let Some(ended) = tasks.try_join_next() {
			report_task(ended);
		}
		tasks.spawn(work.in_current_span());
	}

	pub fn pool(&self) -> &PgPool {
		&self.pool
	}

	pub fn concierge(&self) -> &dyn IdentityPlane {
		self.concierge.as_ref()
	}

	/// A fresh state and PKCE verifier, recorded for the callback, and the authorize URL. For
	/// [`Purpose::Confirm`] concierge is asked to make the person sign in again (`max_age=0`)
	/// even when the evinvest.ltd session exists.
	pub async fn begin(&self, authorize: SignInTarget<'_>, return_to: &str, purpose: Purpose<'_>, now: i64) -> Result<Begun, Report> {
		let verifier = PkceVerifier::generate()?;
		let state = random_state()?;
		let (reauth_for, prompt) = match purpose {
			Purpose::SignIn { prompt } => (None, prompt),
			Purpose::Confirm(session) => (Some(session), None),
		};
		let session_hash = reauth_for.map(SessionKey::as_bytes);
		store::insert_sign_in(&self.pool, &state_hash(&state), verifier.as_str(), return_to, session_hash, now + SIGN_IN_TTL_SECS).await?;
		let mut authorize_url = Authorize {
			concierge_origin: authorize.concierge_origin,
			client_id: authorize.client_id,
			redirect_uri: authorize.redirect_uri,
			state: &state,
			verifier: &verifier,
			prompt,
		}
		.url();
		// `evconcierge_client` 0.5 has no `max_age`; the parameter is OIDC's, appended as is.
		if reauth_for.is_some() {
			authorize_url.push_str("&max_age=0");
		}
		Ok(Begun { state, authorize_url })
	}

	/// Redeem the sign-in `state` names, once. The caller has already compared it with the
	/// browser's cookie; this is the half that holds across replicas and replays.
	pub async fn redeem(&self, state: &str, now: i64) -> Result<Option<Pending>, Report> {
		let Some(row) = store::take_sign_in(&self.pool, &state_hash(state), now).await? else {
			return Ok(None);
		};
		let reauth_for = match row.reauth_for {
			None => None,
			Some(hash) => Some(SessionKey(hash.try_into().map_err(|_| eyre!("a stored confirmation names no session hash"))?)),
		};
		Ok(Some(Pending {
			verifier: PkceVerifier::from_stored(row.verifier),
			return_to: row.return_to,
			reauth_for,
		}))
	}

	/// Keep the access token of a sign-in the session's person just confirmed as the session's
	/// proof of who asks for the next owner-level act. The session's own tokens are not touched.
	/// The refresh token of the confirmation is not kept: the proof is good for two minutes, and
	/// the session rotates on its own pair.
	pub async fn keep_proof(&self, cookie: &str, tokens: &ClientTokens, now: i64) -> Result<(), ProofError> {
		let key = SessionKey::of_cookie(cookie).ok_or(ProofError::SessionGone)?;
		let row = store::get_session(&self.pool, key.as_bytes())
			.await?
			.filter(|row| row.expires_at > now)
			.ok_or(ProofError::SessionGone)?;
		if tokens.user_id != row.user_id {
			return Err(ProofError::OtherUser);
		}
		let confirmed_at = claim::auth_time(&tokens.access_token).ok_or(ProofError::NotFresh)?;
		let use_by = confirmed_at + PROOF_WINDOW_SECS - PROOF_MARGIN_SECS;
		if use_by <= now || confirmed_at > now + PROOF_SKEW_SECS {
			return Err(ProofError::NotFresh);
		}
		let sealed = TokenKey::of_cookie(cookie)?.seal(Which::Proof, key.as_bytes(), &tokens.access_token)?;
		store::prune_proofs(&self.pool, now).await?;
		if !store::put_proof(&self.pool, key.as_bytes(), &sealed, use_by.min(tokens.access_expires_at)).await? {
			return Err(ProofError::SessionGone);
		}
		Ok(())
	}

	/// The session's confirmed sign-in, taken once: `None` when there is none, or it is too old
	/// for concierge to take. A proof that does not open under the session's cookie was not
	/// sealed for it, and is dropped like a missing one.
	pub async fn take_proof(&self, cookie: &str, session: &Session, now: i64) -> Result<Option<String>, Report> {
		let Some(sealed) = store::take_proof(&self.pool, session.key.as_bytes(), now).await? else {
			return Ok(None);
		};
		match TokenKey::of_cookie(cookie)?.open(Which::Proof, session.key.as_bytes(), &sealed) {
			Ok(proof) => Ok(Some(proof)),
			Err(err) => {
				tracing::error!(error = ?err, user_id = %session.user_id, "a confirmed sign-in does not open under its session's cookie; dropped");
				Ok(None)
			}
		}
	}

	/// Open a session for the pair concierge just issued. Whatever is past its deadline —
	/// sessions and abandoned sign-ins — goes on the way: here, behind a code concierge
	/// issued, and not in the login, which anyone can call (security review F1).
	pub async fn open(&self, tokens: &ClientTokens, now: i64) -> Result<Opened, Report> {
		let pruned = store::prune(&self.pool, now).await?;
		if pruned > 0 {
			tracing::debug!(pruned, "dropped expired sign-ins and sessions");
		}
		let cookie = random_token()?;
		let key = SessionKey::of_cookie(&cookie).ok_or_else(|| eyre!("a fresh session id is not one"))?;
		let (access, refresh) = seal_pair(&TokenKey::of_cookie(&cookie)?, &key, tokens)?;
		let expires_at = deadline(now, now, tokens.refresh_expires_at);
		store::insert_session(&self.pool, key.as_bytes(), tokens.user_id, &new_tokens(&access, &refresh, tokens, expires_at), now).await?;
		Ok(Opened { cookie, csrf: random_token()? })
	}

	/// The session a cookie names, its access token rotated first when it is about to lapse.
	///
	/// A refresh token is presented to concierge once — twice, and concierge revokes the
	/// family — so rotations are serialised: within this process by a lock per session,
	/// across replicas by a lease on the row that only one conditional UPDATE can take. The
	/// rotated pair is written only over the pair the rotation started from. If an answer is
	/// lost after concierge rotated, the next rotation presents a spent token and the
	/// session closes: it fails closed, never open.
	///
	/// So a rotation is this store's task, not the request's: a browser that hangs up, or the
	/// router's deadline, drops the request, and the pair concierge already issued must be
	/// stored all the same.
	pub async fn resolve(self: &Arc<Self>, cookie: &str, now: i64) -> Result<Session, SessionError> {
		let key = SessionKey::of_cookie(cookie).ok_or(SessionError::Missing)?;
		let tokens = TokenKey::of_cookie(cookie)?;
		let row = self.live_row(&key, now).await?;
		if row.access_expires_at > now + REFRESH_AHEAD_SECS {
			return self.live(key, &tokens, row).await;
		}
		let flight = {
			let mut map = self.rotations.lock().unwrap_or_else(PoisonError::into_inner);
			// A lock only the map holds has nobody rotating and nobody in line.
			map.retain(|_, flight| Arc::strong_count(flight) > 1);
			map.entry(key).or_default().clone()
		};
		// Taken here and given to the task: a request dropped while in line starts nothing,
		// and one dropped later leaves the next in line waiting for the rotation it began.
		let turn = flight.lock_owned().await;
		let (done, answer) = oneshot::channel();
		let sessions = Arc::clone(self);
		self.run(async move {
			let result = sessions.rotate(key, &tokens).await;
			drop(turn);
			if let Err(Err(SessionError::Internal(err))) = done.send(result) {
				tracing::error!(error = ?err, "a session rotation failed after its request had gone");
			}
		});
		answer.await.unwrap_or_else(|_| Err(SessionError::Internal(eyre!("a session rotation ended without an answer"))))
	}

	async fn live_row(&self, key: &SessionKey, now: i64) -> Result<store::SessionRow, SessionError> {
		let row = store::get_session(&self.pool, key.as_bytes()).await?.ok_or(SessionError::Missing)?;
		if row.expires_at <= now {
			store::delete_session(&self.pool, key.as_bytes()).await?;
			return Err(SessionError::Missing);
		}
		Ok(row)
	}

	/// The session of a live row, its access token opened. A row that does not open under
	/// the cookie that names it was altered, or written by something else: it is closed,
	/// never served.
	async fn live(&self, key: SessionKey, tokens: &TokenKey, row: store::SessionRow) -> Result<Session, SessionError> {
		match tokens.open(Which::Access, key.as_bytes(), &row.access_sealed) {
			Ok(access_token) => Ok(Session {
				key,
				user_id: row.user_id,
				access_token,
				access_expires_at: row.access_expires_at,
			}),
			Err(err) => Err(self.unreadable(&key, err).await),
		}
	}

	async fn unreadable(&self, key: &SessionKey, err: Report) -> SessionError {
		tracing::error!(error = ?err, "a session row does not open under its own cookie; closed");
		match self.close(key).await {
			Ok(_) => SessionError::Missing,
			Err(close) => SessionError::Internal(close),
		}
	}

	async fn rotate(&self, key: SessionKey, tokens: &TokenKey) -> Result<Session, SessionError> {
		let waited = Instant::now();
		let row = loop {
			// Read afresh each time round: this loop can wait seconds behind another holder,
			// and a lease or freshness judged from the request's start would be stale by as
			// much (security review F4).
			let now = crate::now_secs();
			let row = self.live_row(&key, now).await?;
			if row.access_expires_at > now + REFRESH_AHEAD_SECS {
				// Rotated while this request waited: here, or by another replica.
				return self.live(key, tokens, row).await;
			}
			if store::claim_rotation(&self.pool, key.as_bytes(), row.access_expires_at, now, now + ROTATION_LEASE_SECS).await? {
				break row;
			}
			if waited.elapsed() >= ROTATION_WAIT {
				tracing::warn!(user_id = %row.user_id, "another replica holds the session's rotation");
				return Err(SessionError::Unavailable);
			}
			tokio::time::sleep(ROTATION_POLL).await;
		};
		let claimed = Instant::now();
		let seen = row.access_expires_at;
		let refresh_token = match tokens.open(Which::Refresh, key.as_bytes(), &row.refresh_sealed) {
			Ok(token) => token,
			Err(err) => return Err(self.unreadable(&key, err).await),
		};
		match self.concierge.refresh(&refresh_token).await {
			Ok(rotated) => {
				if rotated.user_id != row.user_id {
					store::delete_refused(&self.pool, key.as_bytes(), seen).await?;
					return Err(SessionError::Internal(eyre!("concierge rotated a session into another user")));
				}
				let (access, refresh) = seal_pair(tokens, &key, &rotated)?;
				// The cached answer describes the token being replaced.
				self.forget_me(&key);
				let expires_at = deadline(row.created_at, crate::now_secs(), rotated.refresh_expires_at);
				if !self.store_rotated(&key, seen, &new_tokens(&access, &refresh, &rotated, expires_at), claimed).await? {
					// The lease was taken over while concierge answered: that holder's pair,
					// from the same refresh token, is the one concierge keeps.
					tracing::warn!(user_id = %row.user_id, "a session was rotated twice; keeping the row's pair");
					return Err(SessionError::Unavailable);
				}
				Ok(Session {
					key,
					user_id: row.user_id,
					access_token: rotated.access_token,
					access_expires_at: rotated.access_expires_at,
				})
			}
			Err(ConciergeError::Refused { code }) => {
				store::delete_refused(&self.pool, key.as_bytes(), seen).await?;
				self.forget_me(&key);
				tracing::info!(user_id = %row.user_id, ?code, "concierge refused a session refresh; session closed");
				Err(SessionError::Rejected)
			}
			Err(err) => {
				store::release_rotation(&self.pool, key.as_bytes(), seen).await?;
				if err.is_transient() {
					tracing::warn!(user_id = %row.user_id, error = %err, "concierge unavailable for a session refresh");
					Err(SessionError::Unavailable)
				} else {
					Err(SessionError::Internal(Report::new(err).wrap_err("rotating a session")))
				}
			}
		}
	}

	/// Write the pair of a rotation `claimed` then. The old refresh token is spent by now, so a
	/// pair lost to a short fault of the store would have the next rotation present it again,
	/// and concierge revoke the family as stolen. The write is conditional on the pair it
	/// replaces, so one that did land is not repeated.
	async fn store_rotated(&self, key: &SessionKey, seen: i64, pair: &store::NewTokens<'_>, claimed: Instant) -> Result<bool, Report> {
		//LOOP: ends with the first answer of the store, or ROTATION_STORE_FOR after the claim.
		loop {
			match store::set_tokens(&self.pool, key.as_bytes(), seen, pair).await {
				Err(err) if claimed.elapsed() < ROTATION_STORE_FOR => {
					tracing::warn!(error = ?err, "a rotated session was not stored; trying again");
					tokio::time::sleep(ROTATION_STORE_RETRY).await;
				}
				answer => return answer,
			}
		}
	}

	/// `GetMe` for a resolved session — cached for [`ME_TTL`] unless `fresh`. A refusal is
	/// concierge saying the token is dead (signed out on evinvest.ltd, held, disabled): the
	/// session closes here too. Asked once more on a timeout: one slow answer should not be
	/// a 503 for the user.
	///
	/// A fresh answer is also set against the revoke generation the session's access token was
	/// issued with: an account now at a higher `token_version` than the token has been revoked
	/// since, and the session closes whatever `GetMe` was willing to say. The cache holds only
	/// answers that passed that check, is dropped with the session and with every rotation
	/// (a rotated pair is a new token to judge), and bounds a screen, not an action:
	/// invest-core refuses a revoked token itself on every call.
	pub async fn me(&self, session: &Session, fresh: bool) -> Result<Me, SessionError> {
		if !fresh && let Some(me) = self.cached_me(&session.key) {
			return Ok(me);
		}
		let answer = match self.concierge.me(&session.access_token).await {
			Err(err) if err.is_transient() => self.concierge.me(&session.access_token).await,
			answer => answer,
		};
		match answer {
			Ok(me) if me.user_id == session.user_id => {
				let issued = claim::token_version(&session.access_token);
				if issued.is_some_and(|issued| issued < me.token_version) {
					tracing::info!(user_id = %session.user_id, ?issued, now = me.token_version, "access token predates a revoke; session closed");
					self.close(&session.key).await?;
					return Err(SessionError::Rejected);
				}
				self.remember_me(session.key, me.clone());
				Ok(me)
			}
			Ok(_) => Err(SessionError::Internal(eyre!("GetMe answered another user than the session's"))),
			Err(ConciergeError::Refused { code }) => {
				tracing::info!(user_id = %session.user_id, ?code, "GetMe refused; session closed");
				self.close(&session.key).await?;
				Err(SessionError::Rejected)
			}
			Err(err) if err.is_transient() => {
				tracing::warn!(error = %err, "concierge unavailable for GetMe");
				Err(SessionError::Unavailable)
			}
			Err(err) => Err(SessionError::Internal(Report::new(err).wrap_err("GetMe"))),
		}
	}

	/// Close a session; whose it was, or `None` when there was none.
	pub async fn close(&self, key: &SessionKey) -> Result<Option<Uuid>, Report> {
		self.forget_me(key);
		store::delete_session(&self.pool, key.as_bytes()).await
	}

	fn cached_me(&self, key: &SessionKey) -> Option<Me> {
		let cache = self.me.lock().unwrap_or_else(PoisonError::into_inner);
		cache.get(key).filter(|(at, _)| at.elapsed() < ME_TTL).map(|(_, me)| me.clone())
	}

	fn remember_me(&self, key: SessionKey, me: Me) {
		let mut cache = self.me.lock().unwrap_or_else(PoisonError::into_inner);
		// Bounded without a sweeper: stale entries go whenever the map has grown.
		if cache.len() >= 1024 {
			cache.retain(|_, (at, _)| at.elapsed() < ME_TTL);
		}
		cache.insert(key, (Instant::now(), me));
	}

	fn forget_me(&self, key: &SessionKey) {
		self.me.lock().unwrap_or_else(PoisonError::into_inner).remove(key);
	}
}

/// What a round trip to concierge is for.
#[derive(Clone, Copy)]
pub enum Purpose<'a> {
	SignIn {
		prompt: Option<Prompt>,
	},
	/// This session's person confirms their sign-in for one owner-level act (D24(1)).
	/// concierge refuses a `prompt` beside `max_age`, so it takes none.
	Confirm(&'a SessionKey),
}
/// The fixed half of an authorize request: who signs in, and where concierge returns.
pub struct SignInTarget<'a> {
	pub concierge_origin: &'a str,
	pub client_id: &'a str,
	pub redirect_uri: &'a str,
}
fn digest(domain: &[u8], value: &str) -> [u8; 32] {
	let mut h = Sha256::new();
	h.update(domain);
	h.update(value.as_bytes());
	h.finalize().into()
}

fn state_hash(state: &str) -> [u8; 32] {
	digest(b"invest-cabinet/sign-in/v1/", state)
}

/// When a session opened at `opened_at` and last rotated `now` ends: with the refresh token
/// concierge issued, and never past this side's own limits. Only a rotation moves it, and an
/// access token lives minutes, so the last rotation stands for the last use.
fn deadline(opened_at: i64, now: i64, refresh_expires_at: i64) -> i64 {
	refresh_expires_at.min(now + SESSION_IDLE_SECS).min(opened_at + SESSION_MAX_SECS)
}

impl std::fmt::Debug for Session {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		f.debug_struct("Session")
			.field("user_id", &self.user_id)
			.field("access_expires_at", &self.access_expires_at)
			.finish_non_exhaustive()
	}
}

impl Drop for SocketSlot {
	fn drop(&mut self) {
		let mut counts = self.counts.lock().unwrap_or_else(PoisonError::into_inner);
		if let Some(n) = counts.get_mut(&self.key) {
			*n -= 1;
			if *n == 0 {
				counts.remove(&self.key);
			}
		}
	}
}

fn seal_pair(key: &TokenKey, session: &SessionKey, tokens: &ClientTokens) -> Result<(Vec<u8>, Vec<u8>), Report> {
	Ok((
		key.seal(Which::Access, session.as_bytes(), &tokens.access_token)?,
		key.seal(Which::Refresh, session.as_bytes(), &tokens.refresh_token)?,
	))
}

fn report_task(ended: Result<(), tokio::task::JoinError>) {
	if let Err(err) = ended {
		tracing::error!(error = %err, "a session rotation did not run to its end");
	}
}

fn new_tokens<'a>(access: &'a [u8], refresh: &'a [u8], tokens: &ClientTokens, expires_at: i64) -> store::NewTokens<'a> {
	store::NewTokens {
		access_sealed: access,
		access_expires_at: tokens.access_expires_at,
		refresh_sealed: refresh,
		expires_at,
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn only_a_session_shaped_cookie_names_a_session() {
		let id = random_token().unwrap();
		assert_eq!(id.len(), 64);
		assert!(SessionKey::of_cookie(&id).is_some());
		assert!(SessionKey::of_cookie(&id.to_uppercase()).is_none(), "ids are lowercase hex");
		assert!(SessionKey::of_cookie("short").is_none());
		assert!(SessionKey::of_cookie(&format!("{}g", &id[..63])).is_none());
	}

	#[test]
	fn a_session_ends_at_the_nearest_of_the_three_limits() {
		const DAY: i64 = 86_400;
		let opened = 1_800_000_000;
		assert_eq!(deadline(opened, opened, opened + 7 * DAY), opened + 7 * DAY);
		assert_eq!(deadline(opened, opened + 5 * DAY, opened + 12 * DAY), opened + 12 * DAY, "use slides it");
		assert_eq!(deadline(opened, opened + 5 * DAY, opened + 6 * DAY), opened + 6 * DAY, "never past concierge's own");
		assert_eq!(deadline(opened, opened + 5 * DAY, opened + 90 * DAY), opened + 12 * DAY, "idle, whatever concierge allows");
		assert_eq!(deadline(opened, opened + 28 * DAY, opened + 35 * DAY), opened + 30 * DAY, "absolute, however much it is used");
	}

	#[test]
	fn a_sign_in_cookie_is_named_by_the_hash_of_its_state() {
		let tag = sign_in_tag("state-a");
		assert_eq!((tag.len(), tag.bytes().all(|b| b.is_ascii_hexdigit())), (16, true));
		assert_eq!(tag, sign_in_tag("state-a"));
		assert_ne!(tag, sign_in_tag("state-b"));
	}

	#[test]
	fn the_key_is_not_the_cookie() {
		let id = random_token().unwrap();
		let key = SessionKey::of_cookie(&id).unwrap();
		assert_ne!(key.as_bytes(), id.as_bytes());
		assert_eq!(key, SessionKey::of_cookie(&id).unwrap(), "the same cookie names the same row");
	}
}
