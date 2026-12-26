//! The money port's gRPC adapter against a stub `scope.v1.ScopeLedgerService` — banking's
//! own server stubs (`evbanking_contracts`, the pinned rev), served in process. No TLS: the
//! adapter is built over a plain endpoint (`ScopeLedgerClient::with_parts`); what is under
//! test is the wire shape — the bearer every call carries, the amounts parsed off the
//! answer, and how banking's statuses reach the port. Needs no database and no ledger.

use std::{
	sync::{
		Arc, Mutex,
		atomic::{AtomicU16, AtomicU32, AtomicUsize, Ordering},
	},
	time::Duration,
};

use evbanking_contracts::scope::v1::{
	self as pb,
	mandate_request_service_server::{MandateRequestService, MandateRequestServiceServer},
	scope_auth_service_server::{ScopeAuthService, ScopeAuthServiceServer},
	scope_ledger_service_server::{ScopeLedgerService, ScopeLedgerServiceServer},
};
use invest_core::{
	infrastructure::money::{
		grpc::ScopeLedgerClient,
		token::{HostClock, MintedToken, TokenMinter, TokenSource},
	},
	ports::money::{AccountLabel, MandateCaps, MandateOperation, MandateRequest, MoneyKey, MoneyLedger, MoneyLedgerError, NewMandateRequest, Refusal, ReserveRequest, ScopeId, SubjectRef},
};
use invest_domain::{balance::ServiceId, money::Usdt};
use tokio::net::TcpListener;
use tokio_stream::wrappers::TcpListenerStream;
use tonic::{
	Request, Response, Status,
	transport::{Endpoint, Server},
};

const TOKEN: &str = "service-token-for-invest";

/// banking as it stands at the pin: balances and accounts served, the saga RPCs not yet.
#[derive(Clone, Default)]
struct Banking {
	seen: Arc<Seen>,
}

/// What the stub saw: the client's port of the last call of each kind, one per connection, and
/// how many reads of `subject-slow` arrived.
#[derive(Default)]
struct Seen {
	saga_port: AtomicU16,
	user_port: AtomicU16,
	slow_reads: AtomicUsize,
}

fn port<T>(request: &Request<T>) -> u16 {
	request.remote_addr().expect("served over TCP").port()
}

fn authorized<T>(request: &Request<T>) -> Result<(), Status> {
	match request.metadata().get("authorization").and_then(|v| v.to_str().ok()) {
		Some(value) if value == format!("Bearer {TOKEN}") => Ok(()),
		_ => Err(Status::unauthenticated("no service token")),
	}
}

fn not_yet<T>(rpc: &str) -> Result<Response<T>, Status> {
	Err(Status::unimplemented(format!("{rpc} is part 2")))
}

#[tonic::async_trait]
impl ScopeLedgerService for Banking {
	async fn open_account(&self, request: Request<pb::OpenAccountRequest>) -> Result<Response<pb::ScopeAccount>, Status> {
		authorized(&request)?;
		let req = request.into_inner();
		if req.label == "alloc:other" {
			return Err(Status::already_exists("label owned by another client"));
		}
		Ok(Response::new(pb::ScopeAccount {
			scope: req.scope,
			label: req.label,
			balance: "0".into(),
			opened_at: 1_760_000_000,
			owner_client: "invest".into(),
		}))
	}

	async fn reserve(&self, request: Request<pb::ReserveRequest>) -> Result<Response<pb::Hold>, Status> {
		authorized(&request)?;
		if request.get_ref().started_by_person {
			return Err(Status::invalid_argument("invest never draws on main"));
		}
		not_yet("Reserve")
	}

	async fn publish_unit(&self, _: Request<pb::PublishUnitRequest>) -> Result<Response<pb::ScopeUnit>, Status> {
		not_yet("PublishUnit")
	}

	// `subject-1` granted a mandate, `subject-odd` one with an operation this build cannot name;
	// `subject-slow` is never answered.
	async fn get_user_balance(&self, request: Request<pb::GetUserBalanceRequest>) -> Result<Response<pb::UserBalance>, Status> {
		authorized(&request)?;
		self.seen.user_port.store(port(&request), Ordering::SeqCst);
		let req = request.into_inner();
		if req.auth_subject == "subject-slow" {
			self.seen.slow_reads.fetch_add(1, Ordering::SeqCst);
			std::future::pending::<()>().await;
		}
		let (operations, expires_at) = match (req.scope.as_str(), req.auth_subject.as_str()) {
			("invest", "subject-1") => (vec![pb::MandateOperation::Reserve as i32, pb::MandateOperation::BookFill as i32], 0),
			("invest", "subject-odd") => (vec![pb::MandateOperation::Reserve as i32, 99], 1_800_000_000),
			_ => return Err(Status::failed_precondition("mandate_required")),
		};
		Ok(Response::new(pb::UserBalance {
			available: "12.5".into(),
			held: "3".into(),
			main_available: String::new(),
			mandate: Some(pb::UserMandate {
				mandate_id: "m-1".into(),
				operations,
				cap_per_op: "100".into(),
				cap_24h: "500".into(),
				cap_outstanding: "500".into(),
				used_24h: "3".into(),
				outstanding: "3".into(),
				expires_at,
			}),
		}))
	}

	async fn capture(&self, _: Request<pb::CaptureRequest>) -> Result<Response<pb::Hold>, Status> {
		not_yet("Capture")
	}

	async fn void(&self, _: Request<pb::VoidRequest>) -> Result<Response<pb::Hold>, Status> {
		not_yet("Void")
	}

	async fn charge(&self, _: Request<pb::ChargeRequest>) -> Result<Response<pb::ScopeCharge>, Status> {
		not_yet("Charge")
	}

	async fn payout(&self, _: Request<pb::PayoutRequest>) -> Result<Response<pb::ScopePayout>, Status> {
		not_yet("Payout")
	}

	async fn transfer(&self, request: Request<pb::TransferRequest>) -> Result<Response<pb::ScopeTransfer>, Status> {
		authorized(&request)?;
		Err(Status::failed_precondition("approval_required"))
	}

	async fn request_payout(&self, _: Request<pb::RequestPayoutRequest>) -> Result<Response<pb::PendingOperation>, Status> {
		not_yet("RequestPayout")
	}

	async fn request_transfer(&self, _: Request<pb::RequestTransferRequest>) -> Result<Response<pb::PendingOperation>, Status> {
		not_yet("RequestTransfer")
	}

	async fn get_pending_operation(&self, _: Request<pb::GetPendingOperationRequest>) -> Result<Response<pb::PendingOperation>, Status> {
		not_yet("GetPendingOperation")
	}

	async fn get_balances(&self, request: Request<pb::GetBalancesRequest>) -> Result<Response<pb::GetBalancesResponse>, Status> {
		authorized(&request)?;
		self.seen.saga_port.store(port(&request), Ordering::SeqCst);
		let req = request.into_inner();
		let mut accounts = Vec::new();
		for label in req.labels {
			let balance = match label.as_str() {
				"alloc:fee" => "1250.5",
				"alloc:broken" => "a lot",
				_ => return Err(Status::not_found("not_found")),
			};
			accounts.push(pb::ScopeAccount {
				scope: req.scope.clone(),
				label,
				balance: balance.into(),
				opened_at: 1_760_000_000,
				owner_client: "invest".into(),
			});
		}
		Ok(Response::new(pb::GetBalancesResponse { accounts }))
	}

	async fn get_hold(&self, _: Request<pb::GetHoldRequest>) -> Result<Response<pb::Hold>, Status> {
		not_yet("GetHold")
	}

	// Two pages of `book_order:` holds, as banking pages them: by hold id, the second page's
	// token being the first's reply. The prefix is checked, not applied: a request that
	// loses it fails here.
	async fn list_holds(&self, request: Request<pb::ListHoldsRequest>) -> Result<Response<pb::ListHoldsResponse>, Status> {
		authorized(&request)?;
		let req = request.into_inner();
		if req.subject_ref_prefix != "book_order:" || !req.scope.is_empty() {
			return Err(Status::invalid_argument("unexpected filter"));
		}
		let hold = |id: &str| pb::Hold {
			hold_id: id.into(),
			scope: "invest".into(),
			auth_subject: "subject-1".into(),
			amount: "10".into(),
			captured: "0".into(),
			remaining: "10".into(),
			state: pb::HoldState::Active as i32,
			expires_at: 0,
			created_at: 1_760_000_000,
			subject_ref: format!("book_order:{id}"),
			mandate_id: String::new(),
			placed_by_client: "invest".into(),
			spilled: String::new(),
		};
		Ok(Response::new(match req.page_token.as_str() {
			"" => pb::ListHoldsResponse {
				holds: vec![hold("h-1")],
				next_page_token: "after-h-1".into(),
			},
			"after-h-1" => pb::ListHoldsResponse {
				holds: vec![hold("h-2")],
				next_page_token: String::new(),
			},
			_ => return Err(Status::invalid_argument("unknown token")),
		}))
	}
}

#[tonic::async_trait]
impl MandateRequestService for Banking {
	async fn create_mandate_request(&self, request: Request<pb::CreateMandateRequestRequest>) -> Result<Response<pb::MandateRequest>, Status> {
		authorized(&request)?;
		let req = request.into_inner();
		let grant_url = match req.idempotency_key.as_str() {
			"ungranted" => return Err(Status::invalid_argument("client invest may not draw on compartments in scope invest")),
			"script" => "javascript:alert(1)",
			_ => "https://evinvest.test/wallet/mandate?request=r-1",
		};
		// The terms come back as banking stored them, so the test reads what was sent.
		Ok(Response::new(pb::MandateRequest {
			request_id: format!("{:?}|{}|{}|{}|{}", req.operations, req.cap_per_op, req.cap_24h, req.cap_outstanding, req.cap_book_fill_24h),
			scope: req.scope,
			operations: req.operations,
			cap_per_op: req.cap_per_op,
			cap_24h: req.cap_24h,
			cap_outstanding: req.cap_outstanding,
			cap_book_fill_24h: req.cap_book_fill_24h,
			mandate_expires_at: req.mandate_expires_at,
			expires_at: 1_760_086_400,
			created_at: 1_760_000_000,
			grant_url: grant_url.into(),
		}))
	}
}

/// Hands out one fixed token, valid for ten minutes by the host clock.
struct FixedMinter(String);

#[tonic::async_trait]
impl TokenMinter for FixedMinter {
	async fn mint(&self) -> Result<MintedToken, Status> {
		Ok(MintedToken::new(self.0.clone(), invest_core::infrastructure::now_unix() + 600))
	}
}

/// banking on an ephemeral port, and a client to it carrying `token`.
async fn banking(token: &str) -> ScopeLedgerClient {
	banking_seen(token).await.0
}

async fn banking_seen(token: &str) -> (ScopeLedgerClient, Arc<Seen>) {
	let stub = Banking::default();
	let seen = stub.seen.clone();
	let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
	let addr = listener.local_addr().unwrap();
	tokio::spawn(
		Server::builder()
			.add_service(ScopeLedgerServiceServer::new(stub.clone()))
			.add_service(MandateRequestServiceServer::new(stub))
			.serve_with_incoming(TcpListenerStream::new(listener)),
	);
	let endpoint = Endpoint::from_shared(format!("http://{addr}")).unwrap();
	let tokens = TokenSource::new(Arc::new(FixedMinter(token.into())), Arc::new(HostClock));
	(ScopeLedgerClient::with_parts(endpoint, |_| tokens), seen)
}

fn label(raw: &str) -> AccountLabel {
	AccountLabel::parse(raw).unwrap()
}

#[tokio::test]
async fn balances_carry_the_service_token_and_parse_banking_s_decimals() {
	let client = banking(TOKEN).await;
	let accounts = client.balances(&ScopeId::invest(), &[AccountLabel::allocation(&ServiceId::fee()).unwrap()]).await.unwrap();
	assert_eq!(accounts.len(), 1);
	assert_eq!(accounts[0].label, label("alloc:fee"));
	assert_eq!(accounts[0].balance, Usdt::parse_decimal("1250.5").unwrap());

	// An account invest does not own reads as NOT_FOUND, which the NAV read takes as no cash.
	assert!(matches!(client.balances(&ScopeId::invest(), &[label("alloc:unknown")]).await, Err(MoneyLedgerError::NotFound)));
	// An amount the contract does not allow is banking's bug, not a number to price on.
	assert!(matches!(client.balances(&ScopeId::invest(), &[label("alloc:broken")]).await, Err(MoneyLedgerError::Protocol(_))));
}

#[tokio::test]
async fn a_wrong_token_is_unavailable_not_a_refusal() {
	let client = banking("someone-else").await;
	let err = client.balances(&ScopeId::invest(), &[label("alloc:fee")]).await.unwrap_err();
	assert!(matches!(err, MoneyLedgerError::Unavailable(_)), "{err:?}");
}

#[tokio::test]
async fn an_rpc_banking_does_not_serve_yet_is_unimplemented_and_a_refusal_is_its_reason() {
	let client = banking(TOKEN).await;
	let reserve = ReserveRequest {
		scope: ScopeId::invest(),
		auth_subject: "subject-1".into(),
		amount: Usdt::parse_decimal("10").unwrap(),
		ttl_seconds: None,
		key: MoneyKey::parse("sub-1").unwrap(),
		subject_ref: SubjectRef::try_new("subscription", uuid::Uuid::new_v4()).unwrap(),
	};
	assert!(matches!(client.reserve(&reserve).await, Err(MoneyLedgerError::Unimplemented { rpc: "Reserve" })));

	let sweep = invest_core::ports::money::FeeSweepRequest {
		scope: ScopeId::invest(),
		from: label("alloc:service_arb"),
		amount: Usdt::parse_decimal("5").unwrap(),
		key: MoneyKey::parse("sweep-1").unwrap(),
		subject_ref: SubjectRef::try_new("fee_settlement", uuid::Uuid::new_v4()).unwrap(),
	};
	assert!(matches!(client.sweep_fees(&sweep).await, Err(MoneyLedgerError::Refused(Refusal::ApprovalRequired))));

	let opened = client
		.open_account(&ScopeId::invest(), &label("alloc:service_arb"), &MoneyKey::parse("open-1").unwrap())
		.await
		.unwrap();
	assert_eq!((opened.label, opened.balance), (label("alloc:service_arb"), Usdt::ZERO));
	let taken = client.open_account(&ScopeId::invest(), &label("alloc:other"), &MoneyKey::parse("open-2").unwrap()).await;
	assert!(matches!(taken, Err(MoneyLedgerError::IdempotencyConflict(_))));
}

#[tokio::test]
async fn list_holds_walks_every_page_and_carries_the_placement_time() {
	let client = banking(TOKEN).await;
	let holds = client.list_holds("book_order:").await.unwrap();
	let ids: Vec<&str> = holds.iter().map(|hold| hold.id.0.as_str()).collect();
	assert_eq!(ids, ["h-1", "h-2"]);
	assert!(holds.iter().all(|hold| hold.created_at == 1_760_000_000 && hold.scope == ScopeId::invest()));
	assert_eq!(holds[1].subject_ref, "book_order:h-2");
}

#[tokio::test]
async fn a_user_s_account_is_read_under_their_mandate_and_not_without_it() {
	let client = banking(TOKEN).await;
	let balance = client.user_balance(&ScopeId::invest(), "subject-1").await.unwrap();
	assert_eq!((balance.available.to_decimal_string(), balance.held.to_decimal_string()), ("12.5".into(), "3".into()));
	assert_eq!((balance.mandate.operations.as_slice(), balance.mandate.expires_at), (&MandateOperation::REQUESTED[..], None));

	let odd = client.user_balance(&ScopeId::invest(), "subject-odd").await.unwrap().mandate;
	assert_eq!((odd.operations.as_slice(), odd.expires_at), (&[MandateOperation::Reserve][..], Some(1_800_000_000)));

	let none = client.user_balance(&ScopeId::invest(), "subject-2").await;
	assert!(matches!(none, Err(MoneyLedgerError::Refused(Refusal::MandateRequired))), "{none:?}");
}

/// Pages waiting on a hung banking neither hold a connection's worth of calls nor touch the
/// one the money sagas use, and each hears of it before the cabinet stops waiting (10 s).
#[tokio::test]
async fn user_reads_hang_apart_from_the_sagas_and_not_for_long() {
	let (client, seen) = banking_seen(TOKEN).await;
	let client = Arc::new(client);
	let mut reads = tokio::task::JoinSet::new();
	for _ in 0..20 {
		let client = client.clone();
		reads.spawn(async move { client.user_balance(&ScopeId::invest(), "subject-slow").await });
	}
	let arrived = async {
		while seen.slow_reads.load(Ordering::SeqCst) < 16 {
			tokio::time::sleep(Duration::from_millis(5)).await;
		}
	};
	tokio::time::timeout(Duration::from_secs(3), arrived).await.expect("16 reads reach banking");
	client.balances(&ScopeId::invest(), &[label("alloc:fee")]).await.unwrap();
	assert_eq!(seen.slow_reads.load(Ordering::SeqCst), 16, "the rest wait for a free slot");
	assert_ne!(seen.user_port.load(Ordering::SeqCst), seen.saga_port.load(Ordering::SeqCst), "one connection each");

	let answers = tokio::time::timeout(Duration::from_secs(8), reads.join_all()).await.expect("the wait for a slot counts too");
	assert_eq!(answers.len(), 20);
	assert!(answers.iter().all(|answer| matches!(answer, Err(MoneyLedgerError::Unavailable(_)))), "{answers:?}");
}

#[tokio::test]
async fn a_mandate_is_asked_for_with_the_caps_and_never_with_spill() {
	let client = banking(TOKEN).await;
	let usdt = |raw: &str| Usdt::parse_decimal(raw).unwrap();
	let ask = async |key: &str| {
		client
			.request_mandate(&NewMandateRequest {
				scope: ScopeId::invest(),
				caps: MandateCaps::try_new(usdt("100"), usdt("500"), usdt("400"), usdt("300")).unwrap(),
				key: MoneyKey::parse(key).unwrap(),
			})
			.await
	};
	assert_eq!(
		ask("mandate:1").await.unwrap(),
		MandateRequest {
			id: "[1, 3]|100|500|400|300".into(),
			grant_url: "https://evinvest.test/wallet/mandate?request=r-1".into(),
			expires_at: 1_760_086_400,
		}
	);
	assert!(matches!(ask("ungranted").await, Err(MoneyLedgerError::Invalid(_))));
	assert!(matches!(ask("script").await, Err(MoneyLedgerError::Protocol(_))), "only a web address reaches the browser");
}

/// How the stub `ScopeAuthService` behaves.
#[derive(Clone, Copy)]
enum Mint {
	/// `TOKEN`, valid for the given seconds; a second mint inside 5 s is refused as banking
	/// refuses it.
	Token {
		ttl: i64,
	},
	/// A token the ledger stub does not accept — one banking has revoked or let lapse.
	WrongToken,
	Unauthenticated,
	NotGranted,
}

struct Minting {
	mints: Arc<AtomicU32>,
	mode: Mint,
	last: Mutex<Option<std::time::Instant>>,
}

#[tonic::async_trait]
impl ScopeAuthService for Minting {
	async fn mint_service_token(&self, _: Request<pb::MintServiceTokenRequest>) -> Result<Response<pb::MintServiceTokenResponse>, Status> {
		self.mints.fetch_add(1, Ordering::SeqCst);
		let issue = |token: &str, ttl: i64| {
			Response::new(pb::MintServiceTokenResponse {
				token: token.into(),
				expires_at: invest_core::infrastructure::now_unix() + ttl,
			})
		};
		match self.mode {
			Mint::Unauthenticated => Err(Status::unauthenticated("no client for this certificate")),
			Mint::NotGranted => Err(Status::permission_denied("not_granted")),
			Mint::WrongToken => Ok(issue("revoked-token", 300)),
			Mint::Token { ttl } => {
				let mut last = self.last.lock().unwrap();
				if last.is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(5)) {
					return Err(Status::resource_exhausted("minting too often"));
				}
				*last = Some(std::time::Instant::now());
				Ok(issue(TOKEN, ttl))
			}
		}
	}
}

/// banking with the mint RPC on the same listener, and a client that gets its token from it
/// over the wire. Returns the mint counter.
async fn banking_that_mints(mode: Mint) -> (ScopeLedgerClient, Arc<AtomicU32>) {
	let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
	let addr = listener.local_addr().unwrap();
	let mints = Arc::new(AtomicU32::new(0));
	tokio::spawn(
		Server::builder()
			.add_service(ScopeAuthServiceServer::new(Minting {
				mints: mints.clone(),
				mode,
				last: Default::default(),
			}))
			.add_service(ScopeLedgerServiceServer::new(Banking::default()))
			.serve_with_incoming(TcpListenerStream::new(listener)),
	);
	let endpoint = Endpoint::from_shared(format!("http://{addr}")).unwrap();
	(ScopeLedgerClient::with_parts(endpoint, TokenSource::over_channel), mints)
}

async fn read_fee(client: &ScopeLedgerClient) -> Result<(), MoneyLedgerError> {
	client.balances(&ScopeId::invest(), &[label("alloc:fee")]).await.map(|_| ())
}

fn is_unavailable<T: std::fmt::Debug>(result: Result<T, MoneyLedgerError>) -> String {
	match result {
		Err(MoneyLedgerError::Unavailable(message)) => message,
		other => panic!("expected Unavailable, got {other:?}"),
	}
}

#[tokio::test]
async fn the_client_mints_its_token_over_the_wire_once_and_reuses_it() {
	let (client, mints) = banking_that_mints(Mint::Token { ttl: 300 }).await;
	for _ in 0..3 {
		read_fee(&client).await.unwrap();
	}
	assert_eq!(mints.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_short_lived_token_is_still_one_mint_for_a_burst_of_calls() {
	// 30 s is banking's shortest TTL; the margin is a fifth of what was granted, so the
	// burst finds a fresh token, not a renewal per call.
	let (client, mints) = banking_that_mints(Mint::Token { ttl: 30 }).await;
	for _ in 0..4 {
		read_fee(&client).await.unwrap();
	}
	assert_eq!(mints.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_certificate_without_a_client_makes_calls_unavailable_without_a_retry() {
	let (client, mints) = banking_that_mints(Mint::Unauthenticated).await;
	let message = is_unavailable(read_fee(&client).await);
	assert!(message.contains("unavailable") && !message.contains(TOKEN), "{message}");
	// One mint, no backoff loop — and the next call inside the cooldown does not ask again.
	is_unavailable(read_fee(&client).await);
	assert_eq!(mints.load(Ordering::SeqCst), 1);

	// A money call that cannot get a token is not sent either.
	let sweep = invest_core::ports::money::FeeSweepRequest {
		scope: ScopeId::invest(),
		from: label("alloc:service_arb"),
		amount: Usdt::parse_decimal("5").unwrap(),
		key: MoneyKey::parse("sweep-1").unwrap(),
		subject_ref: SubjectRef::try_new("fee_settlement", uuid::Uuid::new_v4()).unwrap(),
	};
	is_unavailable(client.sweep_fees(&sweep).await);
	assert_eq!(mints.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_client_with_no_grant_is_unavailable_too() {
	let (client, mints) = banking_that_mints(Mint::NotGranted).await;
	is_unavailable(read_fee(&client).await);
	assert_eq!(mints.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_token_the_ledger_refuses_is_dropped_and_the_call_is_not_repeated() {
	let (client, mints) = banking_that_mints(Mint::WrongToken).await;
	// The mint works, the ledger answers UNAUTHENTICATED: the call is Unavailable (the saga
	// repeats it under its key), and the token is not kept for the next one.
	is_unavailable(read_fee(&client).await);
	assert_eq!(mints.load(Ordering::SeqCst), 1);
	// Inside banking's 5 s nothing mints again; the caller hears why.
	let message = is_unavailable(read_fee(&client).await);
	assert!(message.contains("unauthenticated"), "{message}");
	assert_eq!(mints.load(Ordering::SeqCst), 1);
}
