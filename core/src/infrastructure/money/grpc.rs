//! The money port over banking's `scope.v1.ScopeLedgerService` (`evbanking_contracts`, the
//! rev pinned in the workspace manifest).
//!
//! banking proves invest twice: the client certificate (mTLS — banking maps its fingerprint
//! to the client id `invest`) and a `typ=service` token whose `sub` must be that same
//! client, sent as `authorization: Bearer …`. The token is banking's to give: it is minted
//! over the same channel and renewed before it lapses ([`TokenSource`]); nothing is
//! provisioned out of band. A mint that fails is [`MoneyLedgerError::Unavailable`] — the
//! call is never sent, and never retried here.
//!
//! Refusals arrive as (code, message) with the machine reason as the whole message; the
//! adapter turns the status into a [`MoneyLedgerError`] and nothing else — the caller
//! decides what a refusal means for its saga.

use std::{future::Future, time::Duration};

use async_trait::async_trait;
use evbanking_contracts::scope::v1::{
	self as pb, mandate_request_service_client::MandateRequestServiceClient, money_event::Kind, money_events_client::MoneyEventsClient, scope_ledger_service_client::ScopeLedgerServiceClient,
};
use invest_domain::{architecture::Gateway, money::Usdt};
use tonic::{
	Code, Request, Status,
	transport::{Certificate, Channel, ClientTlsConfig, Endpoint, Identity},
};

use super::token::TokenSource;
use crate::ports::money::{
	AccountLabel, CaptureRequest, CaptureTo, FeeSweepRequest, Hold, HoldId, HoldState, MandateOperation, MandateRequest, MoneyEvent, MoneyEventKind, MoneyEventPage, MoneyEventSource,
	MoneyKey, MoneyLedger, MoneyLedgerError, NewMandateRequest, OperationId, Payout, PayoutLine, PayoutReason, PayoutRequest, PendingOperation, PendingOperationState, Refusal,
	RequestPayoutRequest, ReserveRequest, ScopeAccount, ScopeId, Transfer, UserBalance, UserMandate, VoidRequest,
};

/// What [`ScopeLedgerClient::request_payout`] calls banking's RESOURCE_EXHAUSTED: too many
/// of invest's operations already wait on an approval in the scope.
pub const APPROVAL_QUEUE_FULL: &str = "approval_queue_full";
/// Deadline on one call. A saga step that times out is retried with the same key, so a
/// short bound costs nothing but a retry, and a hung banking cannot hold a relay pass.
const CALL_TIMEOUT: Duration = Duration::from_secs(10);
/// Deadline on one call a user's page waits for, the token included. Half of what the cabinet's
/// BFF waits for invest-core, so a hung banking is `money_unavailable` there and not a lost
/// answer of invest-core's.
const USER_CALL_TIMEOUT: Duration = Duration::from_secs(5);
/// How many of those calls may be in flight at once.
const USER_CALLS_IN_FLIGHT: usize = 16;

/// Holds asked per `ListHolds` page (banking's maximum) and the pages one walk may take
/// before it is called broken.
const LIST_HOLDS_PAGE: u32 = 500;
const LIST_HOLDS_MAX_PAGES: u32 = 1_000;

/// The scope's fee collector — banking's own account in every scope, the only credit a
/// `FEE_SWEEP` may name.
const FEE_COLLECTOR: &str = "fee";
/// Where banking's scope ledger listens and how invest proves itself to it. Every PEM is
/// the file's contents, read at boot.
pub struct ScopeLedgerConfig {
	/// `https://host:port` — banking's `SCOPE_LEDGER_BIND` (50054 in banking's layout).
	pub addr: String,
	/// The CA banking's server certificate chains to: a cluster-internal CA no public root
	/// vouches for, so it is pinned rather than trusted from the system store.
	pub ca_pem: String,
	/// invest's client certificate and key — the identity banking maps to `invest`.
	pub client_cert_pem: String,
	pub client_key_pem: String,
	/// The name to verify banking's certificate against, when it differs from `addr`'s host.
	pub tls_domain: Option<String>,
}

pub struct ScopeLedgerClient {
	client: ScopeLedgerServiceClient<Channel>,
	/// banking serves `MoneyEvents` on the scope ledger's listener, behind the same mTLS
	/// identity and token.
	events: MoneyEventsClient<Channel>,
	/// The calls a user's page waits for, on a connection of their own: banking serves 64 calls
	/// at once per connection, and page views must not take them from the money sagas.
	user_accounts: ScopeLedgerServiceClient<Channel>,
	mandates: MandateRequestServiceClient<Channel>,
	tokens: TokenSource,
}

impl ScopeLedgerClient {
	/// A client over mTLS. Lazy: nothing is dialled until the first call, so a banking that
	/// is down at boot is a retried call later, not a failed boot.
	pub fn connect(config: &ScopeLedgerConfig) -> color_eyre::Result<Self> {
		let mut tls = ClientTlsConfig::new()
			.ca_certificate(Certificate::from_pem(&config.ca_pem))
			.identity(Identity::from_pem(&config.client_cert_pem, &config.client_key_pem));
		if let Some(domain) = &config.tls_domain {
			tls = tls.domain_name(domain.clone());
		}
		Ok(Self::from_parts(Endpoint::from_shared(config.addr.clone())?.tls_config(tls)?, TokenSource::over_channel))
	}

	/// A client over a given endpoint and token source — the seam the tests use to reach a
	/// stub server without TLS and to script the mint.
	#[cfg(any(test, feature = "test-support"))]
	pub fn with_parts(endpoint: Endpoint, tokens: impl FnOnce(Channel) -> TokenSource) -> Self {
		Self::from_parts(endpoint, tokens)
	}

	fn from_parts(endpoint: Endpoint, tokens: impl FnOnce(Channel) -> TokenSource) -> Self {
		let channel = endpoint.clone().timeout(CALL_TIMEOUT).connect_lazy();
		// Its deadline is `user_call`'s: the endpoint's would not count the wait for a free slot.
		let user_channel = endpoint.concurrency_limit(USER_CALLS_IN_FLIGHT).connect_lazy();
		Self {
			client: ScopeLedgerServiceClient::new(channel.clone()),
			events: MoneyEventsClient::new(channel.clone()),
			user_accounts: ScopeLedgerServiceClient::new(user_channel.clone()),
			mandates: MandateRequestServiceClient::new(user_channel),
			tokens: tokens(channel),
		}
	}

	/// [`Self::send`] for a call a user's page waits for, within [`USER_CALL_TIMEOUT`].
	async fn user_call<C, T, R, Fut>(&self, rpc: &'static str, client: &C, message: T, call: impl FnOnce(C, Request<T>) -> Fut) -> Result<R, MoneyLedgerError>
	where
		C: Clone,
		Fut: Future<Output = Result<tonic::Response<R>, Status>>, {
		match tokio::time::timeout(USER_CALL_TIMEOUT, self.send(client, message, call)).await {
			Ok(answer) => answer.map_err(|status| from_status(rpc, status)),
			Err(_) => Err(MoneyLedgerError::Unavailable(format!("{rpc}: no answer in {USER_CALL_TIMEOUT:?}"))),
		}
	}

	/// One call with a bearer that is good now. A token that cannot be had fails the call
	/// before anything is sent, as UNAVAILABLE — which every caller already reads as "try
	/// again later under the same key". A call banking refuses with UNAUTHENTICATED marks the
	/// token it carried as refused, and is NOT repeated here: the saga repeats it, under its
	/// key, with whatever token the next mint gives.
	async fn send<C, T, R, Fut>(&self, client: &C, message: T, call: impl FnOnce(C, Request<T>) -> Fut) -> Result<R, Status>
	where
		C: Clone,
		Fut: Future<Output = Result<tonic::Response<R>, Status>>, {
		let lease = self.tokens.bearer().await.map_err(|err| Status::unavailable(format!("scope ledger unavailable: {err}")))?;
		let mut request = Request::new(message);
		request.metadata_mut().insert("authorization", lease.header);
		match call(client.clone(), request).await {
			Ok(response) => Ok(response.into_inner()),
			Err(status) => {
				if status.code() == Code::Unauthenticated {
					self.tokens.reject(lease.generation);
				}
				Err(status)
			}
		}
	}
}

impl Gateway for ScopeLedgerClient {}

#[async_trait]
impl MoneyLedger for ScopeLedgerClient {
	async fn open_account(&self, scope: &ScopeId, label: &AccountLabel, key: &MoneyKey) -> Result<ScopeAccount, MoneyLedgerError> {
		let message = pb::OpenAccountRequest {
			scope: scope.as_str().to_owned(),
			label: label.as_str().to_owned(),
			idempotency_key: key.as_str().to_owned(),
		};
		let account = self
			.send(&self.client, message, |mut client, request| async move { client.open_account(request).await })
			.await
			.map_err(|status| from_status("OpenAccount", status))?;
		account_from_proto(account)
	}

	async fn balances(&self, scope: &ScopeId, labels: &[AccountLabel]) -> Result<Vec<ScopeAccount>, MoneyLedgerError> {
		let message = pb::GetBalancesRequest {
			scope: scope.as_str().to_owned(),
			labels: labels.iter().map(|label| label.as_str().to_owned()).collect(),
		};
		let response = self
			.send(&self.client, message, |mut client, request| async move { client.get_balances(request).await })
			.await
			.map_err(|status| from_status("GetBalances", status))?;
		response.accounts.into_iter().map(account_from_proto).collect()
	}

	async fn reserve(&self, request: &ReserveRequest) -> Result<Hold, MoneyLedgerError> {
		let message = pb::ReserveRequest {
			scope: request.scope.as_str().to_owned(),
			auth_subject: request.auth_subject.clone(),
			amount: request.amount.to_decimal_string(),
			ttl_seconds: request.ttl_seconds.unwrap_or(0),
			idempotency_key: request.key.as_str().to_owned(),
			subject_ref: request.subject_ref.as_str().to_owned(),
			// `true` lets banking cover a shortfall from the user's `main`. invest spends only
			// what the user moved to their account in the scope.
			started_by_person: false,
		};
		let hold = self
			.send(&self.client, message, |mut client, request| async move { client.reserve(request).await })
			.await
			.map_err(|status| from_status("Reserve", status))?;
		hold_from_proto(hold)
	}

	async fn capture(&self, request: &CaptureRequest) -> Result<Hold, MoneyLedgerError> {
		let to = match &request.to {
			CaptureTo::Account(label) => pb::account_ref::Account::ScopeLabel(label.as_str().to_owned()),
			CaptureTo::User(auth_subject) => pb::account_ref::Account::AuthSubject(auth_subject.clone()),
		};
		let message = pb::CaptureRequest {
			scope: request.scope.as_str().to_owned(),
			hold_id: request.hold_id.0.clone(),
			to: Some(pb::AccountRef { account: Some(to) }),
			amount: request.amount.map(Usdt::to_decimal_string).unwrap_or_default(),
			idempotency_key: request.key.as_str().to_owned(),
			subject_ref: request.subject_ref.as_str().to_owned(),
		};
		let hold = self
			.send(&self.client, message, |mut client, request| async move { client.capture(request).await })
			.await
			.map_err(|status| from_status("Capture", status))?;
		hold_from_proto(hold)
	}

	async fn void(&self, request: &VoidRequest) -> Result<Hold, MoneyLedgerError> {
		let message = pb::VoidRequest {
			scope: request.scope.as_str().to_owned(),
			hold_id: request.hold_id.0.clone(),
			idempotency_key: request.key.as_str().to_owned(),
			subject_ref: request.subject_ref.as_str().to_owned(),
		};
		let hold = self
			.send(&self.client, message, |mut client, request| async move { client.void(request).await })
			.await
			.map_err(|status| from_status("Void", status))?;
		hold_from_proto(hold)
	}

	async fn hold(&self, scope: &ScopeId, hold_id: &HoldId) -> Result<Hold, MoneyLedgerError> {
		let message = pb::GetHoldRequest {
			scope: scope.as_str().to_owned(),
			hold_id: hold_id.0.clone(),
		};
		let hold = self
			.send(&self.client, message, |mut client, request| async move { client.get_hold(request).await })
			.await
			.map_err(|status| from_status("GetHold", status))?;
		hold_from_proto(hold)
	}

	async fn list_holds(&self, subject_ref_prefix: &str) -> Result<Vec<Hold>, MoneyLedgerError> {
		let mut holds = Vec::new();
		let mut page_token = String::new();
		let mut pages = 0u32;
		loop {
			let message = pb::ListHoldsRequest {
				// Empty: every scope invest holds a grant in — the hold carries its own.
				scope: String::new(),
				subject_ref_prefix: subject_ref_prefix.to_owned(),
				page_size: LIST_HOLDS_PAGE,
				page_token: page_token.clone(),
			};
			let page = self
				.send(&self.client, message, |mut client, request| async move { client.list_holds(request).await })
				.await
				.map_err(|status| from_status("ListHolds", status))?;
			for hold in page.holds {
				holds.push(hold_from_proto(hold)?);
			}
			if page.next_page_token.is_empty() {
				return Ok(holds);
			}
			// A token that does not advance, or a walk with no end, would hold the caller's
			// pass forever; banking's pages are ascending by hold id, so neither happens.
			pages += 1;
			if page.next_page_token == page_token || pages >= LIST_HOLDS_MAX_PAGES {
				return Err(MoneyLedgerError::Protocol(format!(
					"ListHolds does not end: token {:?} after {pages} pages",
					page.next_page_token
				)));
			}
			page_token = page.next_page_token;
		}
	}

	async fn payout(&self, request: &PayoutRequest) -> Result<Payout, MoneyLedgerError> {
		let reason = match request.reason {
			PayoutReason::Redemption => pb::PayoutReason::Redemption,
			PayoutReason::Book => pb::PayoutReason::Book,
			PayoutReason::FeeRebate => pb::PayoutReason::FeeRebate,
		};
		let message = pb::PayoutRequest {
			scope: request.scope.as_str().to_owned(),
			from_label: request.from.as_str().to_owned(),
			lines: request.lines.iter().map(line_to_proto).collect(),
			idempotency_key: request.key.as_str().to_owned(),
			subject_ref: request.subject_ref.as_str().to_owned(),
			memo: String::new(),
			reason: reason as i32,
			// invest charges nobody, so no payout of its gives a charge back.
			refund_of_charge: String::new(),
		};
		let payout = self
			.send(&self.client, message, |mut client, request| async move { client.payout(request).await })
			.await
			.map_err(|status| from_status("Payout", status))?;
		Ok(Payout {
			id: payout.payout_id,
			total: amount(&payout.total)?,
		})
	}

	async fn sweep_fees(&self, request: &FeeSweepRequest) -> Result<Transfer, MoneyLedgerError> {
		let message = pb::TransferRequest {
			scope: request.scope.as_str().to_owned(),
			from_label: request.from.as_str().to_owned(),
			to_label: FEE_COLLECTOR.to_owned(),
			amount: request.amount.to_decimal_string(),
			idempotency_key: request.key.as_str().to_owned(),
			subject_ref: request.subject_ref.as_str().to_owned(),
			memo: String::new(),
			reason: pb::TransferReason::FeeSweep as i32,
		};
		let transfer = self
			.send(&self.client, message, |mut client, request| async move { client.transfer(request).await })
			.await
			.map_err(|status| from_status("Transfer", status))?;
		Ok(Transfer {
			id: transfer.transfer_id,
			amount: amount(&transfer.amount)?,
		})
	}

	async fn request_payout(&self, request: &RequestPayoutRequest) -> Result<PendingOperation, MoneyLedgerError> {
		let message = pb::RequestPayoutRequest {
			scope: request.scope.as_str().to_owned(),
			from_label: request.from.as_str().to_owned(),
			lines: request.lines.iter().map(line_to_proto).collect(),
			distribution: false,
			idempotency_key: request.key.as_str().to_owned(),
			subject_ref: request.subject_ref.as_str().to_owned(),
			memo: request.memo.clone(),
		};
		let operation = self
			.send(&self.client, message, |mut client, request| async move { client.request_payout(request).await })
			.await
			.map_err(|status| match status.code() {
				// banking's cap on a client's operations awaiting approval in one scope: not
				// transient on a relay's clock — it frees only as the owners decide — so the
				// saga reads it as a refusal rather than retrying ahead of every later event.
				Code::ResourceExhausted => MoneyLedgerError::Refused(Refusal::Other(APPROVAL_QUEUE_FULL.to_owned())),
				_ => from_status("RequestPayout", status),
			})?;
		operation_from_proto(operation)
	}

	async fn pending_operation(&self, scope: &ScopeId, operation_id: &OperationId) -> Result<PendingOperation, MoneyLedgerError> {
		let message = pb::GetPendingOperationRequest {
			scope: scope.as_str().to_owned(),
			operation_id: operation_id.0.clone(),
		};
		let operation = self
			.send(&self.client, message, |mut client, request| async move { client.get_pending_operation(request).await })
			.await
			.map_err(|status| from_status("GetPendingOperation", status))?;
		operation_from_proto(operation)
	}

	async fn user_balance(&self, scope: &ScopeId, auth_subject: &str) -> Result<UserBalance, MoneyLedgerError> {
		let message = pb::GetUserBalanceRequest {
			scope: scope.as_str().to_owned(),
			auth_subject: auth_subject.to_owned(),
		};
		let balance = self
			.user_call("GetUserBalance", &self.user_accounts, message, |mut client, request| async move {
				client.get_user_balance(request).await
			})
			.await?;
		user_balance_from_proto(balance)
	}

	async fn request_mandate(&self, request: &NewMandateRequest) -> Result<MandateRequest, MoneyLedgerError> {
		let message = pb::CreateMandateRequestRequest {
			scope: request.scope.as_str().to_owned(),
			operations: MandateOperation::REQUESTED.map(operation_to_proto).to_vec(),
			cap_per_op: request.caps.per_op().to_decimal_string(),
			cap_24h: request.caps.per_24h().to_decimal_string(),
			cap_outstanding: request.caps.outstanding().to_decimal_string(),
			cap_book_fill_24h: request.caps.book_fill_24h().to_decimal_string(),
			// Until revoked. A date would differ between a request and its retry, and banking
			// would refuse the retry as other terms.
			mandate_expires_at: 0,
			idempotency_key: request.key.as_str().to_owned(),
		};
		let created = self
			.user_call("CreateMandateRequest", &self.mandates, message, |mut client, request| async move {
				client.create_mandate_request(request).await
			})
			.await?;
		// The browser is sent there, so anything but a web address stops here. Whose site it is,
		// the cabinet's BFF checks: it is configured with the wallet's origin.
		if created.request_id.is_empty() || !(created.grant_url.starts_with("https://") || created.grant_url.starts_with("http://")) {
			return Err(MoneyLedgerError::Protocol(format!(
				"CreateMandateRequest: request {:?} with the grant page {:?}",
				created.request_id, created.grant_url
			)));
		}
		Ok(MandateRequest {
			id: created.request_id,
			grant_url: created.grant_url,
			expires_at: created.expires_at,
		})
	}
}

#[async_trait]
impl MoneyEventSource for ScopeLedgerClient {
	async fn pull(&self, after_position: i64, limit: u32) -> Result<MoneyEventPage, MoneyLedgerError> {
		let message = pb::PullRequest {
			// Every scope invest holds a grant in: one cursor over `invest` and `sa` alike.
			scope: String::new(),
			after_position,
			limit,
		};
		let page = self
			.send(&self.events, message, |mut client, request| async move { client.pull(request).await })
			.await
			.map_err(|status| from_status("Pull", status))?;
		Ok(MoneyEventPage {
			events: page.events.into_iter().map(event_from_proto).collect::<Result<_, _>>()?,
			next_position: page.next_position,
		})
	}
}

fn line_to_proto(line: &PayoutLine) -> pb::PayoutLine {
	pb::PayoutLine {
		auth_subject: line.auth_subject.clone(),
		amount: line.amount.to_decimal_string(),
	}
}

fn operation_from_proto(operation: pb::PendingOperation) -> Result<PendingOperation, MoneyLedgerError> {
	let state = match pb::PendingOperationState::try_from(operation.state) {
		Ok(pb::PendingOperationState::AwaitingApproval) => PendingOperationState::AwaitingApproval,
		Ok(pb::PendingOperationState::Executed) => PendingOperationState::Executed,
		Ok(pb::PendingOperationState::Rejected) => PendingOperationState::Rejected,
		Ok(pb::PendingOperationState::Failed) => PendingOperationState::Failed,
		Ok(pb::PendingOperationState::Unspecified) | Err(_) => return Err(MoneyLedgerError::Protocol(format!("operation {} carries state {}", operation.operation_id, operation.state))),
	};
	if operation.operation_id.is_empty() {
		return Err(MoneyLedgerError::Protocol("an operation without an id".into()));
	}
	Ok(PendingOperation {
		id: OperationId(operation.operation_id),
		state,
		subject_ref: operation.subject_ref,
		failure_reason: operation.failure_reason,
	})
}

/// An event the consumer can key a dedupe on: banking's `event_id` is the unit of delivery
/// and positions start at 1, so an empty id (every such event would collapse into one
/// "duplicate") or a position below 1 is a broken answer, not an event.
fn event_from_proto(event: pb::MoneyEvent) -> Result<MoneyEvent, MoneyLedgerError> {
	if event.event_id.is_empty() || event.position < 1 {
		return Err(MoneyLedgerError::Protocol(format!("Pull: an event with id {:?} at position {}", event.event_id, event.position)));
	}
	let kind = match Kind::try_from(event.kind) {
		Ok(Kind::AccountOpened) => MoneyEventKind::AccountOpened,
		Ok(Kind::CompartmentIn) => MoneyEventKind::CompartmentIn,
		Ok(Kind::CompartmentOut) => MoneyEventKind::CompartmentOut,
		Ok(Kind::HoldPlaced) => MoneyEventKind::HoldPlaced,
		Ok(Kind::HoldCaptured) => MoneyEventKind::HoldCaptured,
		Ok(Kind::HoldVoided) => MoneyEventKind::HoldVoided,
		Ok(Kind::HoldExpired) => MoneyEventKind::HoldExpired,
		Ok(Kind::Charged) => MoneyEventKind::Charged,
		Ok(Kind::PaidOut) => MoneyEventKind::PaidOut,
		Ok(Kind::Transferred) => MoneyEventKind::Transferred,
		Ok(Kind::InvoiceCreated) => MoneyEventKind::InvoiceCreated,
		Ok(Kind::InvoicePaid) => MoneyEventKind::InvoicePaid,
		Ok(Kind::InvoiceCancelled) => MoneyEventKind::InvoiceCancelled,
		Ok(Kind::InvoiceExpired) => MoneyEventKind::InvoiceExpired,
		Ok(Kind::MandateGranted) => MoneyEventKind::MandateGranted,
		Ok(Kind::MandateRevoked) => MoneyEventKind::MandateRevoked,
		Ok(Kind::OperationRequested) => MoneyEventKind::OperationRequested,
		Ok(Kind::OperationRejected) => MoneyEventKind::OperationRejected,
		Ok(Kind::OperationFailed) => MoneyEventKind::OperationFailed,
		// UNSPECIFIED names nothing either: parked like a kind from a newer banking.
		Ok(Kind::Unspecified) | Err(_) => MoneyEventKind::Unknown(event.kind),
	};
	Ok(MoneyEvent {
		event_id: event.event_id,
		position: event.position,
		scope: event.scope,
		kind,
		ref_id: event.ref_id,
		subject_ref: event.subject_ref,
		failure_reason: event.failure_reason,
	})
}

/// A status as the port names it. The reason of a refusal is the whole message
/// (`scope/v1/ledger.proto`, REFUSALS); anything a retry with the same key may cure is
/// `Unavailable`, since every mutating call is idempotent by that key.
fn from_status(rpc: &'static str, status: Status) -> MoneyLedgerError {
	match status.code() {
		Code::FailedPrecondition | Code::PermissionDenied => MoneyLedgerError::Refused(Refusal::parse(status.message())),
		Code::NotFound => MoneyLedgerError::NotFound,
		Code::AlreadyExists => MoneyLedgerError::IdempotencyConflict(status.message().to_owned()),
		Code::InvalidArgument => MoneyLedgerError::Invalid(format!("{rpc}: {}", status.message())),
		Code::Unimplemented => MoneyLedgerError::Unimplemented { rpc },
		Code::Unavailable | Code::DeadlineExceeded | Code::Cancelled | Code::ResourceExhausted | Code::Aborted | Code::Internal | Code::Unknown | Code::Unauthenticated =>
			MoneyLedgerError::Unavailable(format!("{rpc}: {:?}: {}", status.code(), status.message())),
		Code::Ok | Code::OutOfRange | Code::DataLoss => MoneyLedgerError::Protocol(format!("{rpc}: {:?}: {}", status.code(), status.message())),
	}
}

fn amount(raw: &str) -> Result<Usdt, MoneyLedgerError> {
	Usdt::parse_decimal(raw).map_err(|err| MoneyLedgerError::Protocol(format!("amount '{raw}': {err}")))
}

fn account_from_proto(account: pb::ScopeAccount) -> Result<ScopeAccount, MoneyLedgerError> {
	Ok(ScopeAccount {
		scope: ScopeId::parse(&account.scope).map_err(|err| MoneyLedgerError::Protocol(err.to_string()))?,
		label: AccountLabel::parse(&account.label).map_err(|err| MoneyLedgerError::Protocol(err.to_string()))?,
		balance: amount(&account.balance)?,
		opened_at: account.opened_at,
	})
}

fn operation_to_proto(operation: MandateOperation) -> i32 {
	let operation = match operation {
		MandateOperation::Reserve => pb::MandateOperation::Reserve,
		MandateOperation::Charge => pb::MandateOperation::Charge,
		MandateOperation::BookFill => pb::MandateOperation::BookFill,
		MandateOperation::Spill => pb::MandateOperation::Spill,
	};
	operation as i32
}

fn user_balance_from_proto(balance: pb::UserBalance) -> Result<UserBalance, MoneyLedgerError> {
	// banking answers `mandate_required` rather than a balance with no mandate on it.
	let mandate = balance
		.mandate
		.ok_or_else(|| MoneyLedgerError::Protocol("GetUserBalance: a balance without the mandate it is read under".into()))?;
	Ok(UserBalance {
		available: amount(&balance.available)?,
		held: amount(&balance.held)?,
		mandate: UserMandate {
			id: mandate.mandate_id,
			// One from a newer banking is left out: invest cannot use what it cannot name.
			operations: mandate
				.operations
				.iter()
				.filter_map(|raw| match pb::MandateOperation::try_from(*raw) {
					Ok(pb::MandateOperation::Reserve) => Some(MandateOperation::Reserve),
					Ok(pb::MandateOperation::Charge) => Some(MandateOperation::Charge),
					Ok(pb::MandateOperation::BookFill) => Some(MandateOperation::BookFill),
					Ok(pb::MandateOperation::Spill) => Some(MandateOperation::Spill),
					Ok(pb::MandateOperation::Unspecified) | Err(_) => None,
				})
				.collect(),
			cap_per_op: amount(&mandate.cap_per_op)?,
			cap_24h: amount(&mandate.cap_24h)?,
			cap_outstanding: amount(&mandate.cap_outstanding)?,
			used_24h: amount(&mandate.used_24h)?,
			outstanding: amount(&mandate.outstanding)?,
			expires_at: (mandate.expires_at != 0).then_some(mandate.expires_at),
		},
	})
}

fn hold_from_proto(hold: pb::Hold) -> Result<Hold, MoneyLedgerError> {
	let state = match pb::HoldState::try_from(hold.state) {
		Ok(pb::HoldState::Active) => HoldState::Active,
		Ok(pb::HoldState::Captured) => HoldState::Captured,
		Ok(pb::HoldState::Voided) => HoldState::Voided,
		Ok(pb::HoldState::Expired) => HoldState::Expired,
		Ok(pb::HoldState::Unspecified) | Err(_) => return Err(MoneyLedgerError::Protocol(format!("hold {} carries state {}", hold.hold_id, hold.state))),
	};
	Ok(Hold {
		id: HoldId(hold.hold_id),
		scope: ScopeId::parse(&hold.scope).map_err(|err| MoneyLedgerError::Protocol(err.to_string()))?,
		auth_subject: hold.auth_subject,
		amount: amount(&hold.amount)?,
		captured: amount(&hold.captured)?,
		remaining: amount(&hold.remaining)?,
		state,
		subject_ref: hold.subject_ref,
		created_at: hold.created_at,
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_refusal_is_its_reason_and_unimplemented_is_not_a_refusal() {
		let refused = from_status("Reserve", Status::failed_precondition("mandate_required"));
		assert!(matches!(refused, MoneyLedgerError::Refused(Refusal::MandateRequired)), "{refused:?}");
		let denied = from_status("Transfer", Status::permission_denied("not_granted"));
		assert!(matches!(denied, MoneyLedgerError::Refused(Refusal::NotGranted)), "{denied:?}");
		let not_yet = from_status("Reserve", Status::unimplemented("Reserve is part 2"));
		assert!(matches!(not_yet, MoneyLedgerError::Unimplemented { rpc: "Reserve" }), "{not_yet:?}");
		assert!(matches!(from_status("GetBalances", Status::not_found("x")), MoneyLedgerError::NotFound));
		assert!(matches!(from_status("OpenAccount", Status::already_exists("x")), MoneyLedgerError::IdempotencyConflict(_)));
		assert!(matches!(from_status("Payout", Status::unavailable("down")), MoneyLedgerError::Unavailable(_)));
	}

	#[test]
	fn an_event_kind_this_build_cannot_name_is_unknown_not_ignored() {
		let kind_of = |kind: i32| {
			event_from_proto(pb::MoneyEvent {
				event_id: "e".into(),
				position: 1,
				kind,
				..Default::default()
			})
			.unwrap()
			.kind
		};
		assert_eq!(kind_of(Kind::HoldVoided as i32), MoneyEventKind::HoldVoided);
		assert_eq!(kind_of(Kind::OperationFailed as i32), MoneyEventKind::OperationFailed);
		assert_eq!(kind_of(99), MoneyEventKind::Unknown(99));
		assert_eq!(kind_of(0), MoneyEventKind::Unknown(0));
	}

	#[test]
	fn an_event_without_an_id_or_a_position_is_a_protocol_violation() {
		let event = |event_id: &str, position: i64| pb::MoneyEvent {
			event_id: event_id.into(),
			position,
			kind: Kind::HoldVoided as i32,
			..Default::default()
		};
		assert!(event_from_proto(event("e", 1)).is_ok());
		assert!(matches!(event_from_proto(event("", 1)), Err(MoneyLedgerError::Protocol(_))));
		assert!(matches!(event_from_proto(event("e", 0)), Err(MoneyLedgerError::Protocol(_))));
		assert!(matches!(event_from_proto(event("e", -4)), Err(MoneyLedgerError::Protocol(_))));
	}

	#[test]
	fn an_operation_s_state_must_be_named() {
		let operation = |state: i32| pb::PendingOperation {
			operation_id: "op".into(),
			state,
			..Default::default()
		};
		assert_eq!(
			operation_from_proto(operation(pb::PendingOperationState::Rejected as i32)).unwrap().state,
			PendingOperationState::Rejected
		);
		assert!(matches!(operation_from_proto(operation(0)), Err(MoneyLedgerError::Protocol(_))));
	}

	#[test]
	fn an_unparsable_amount_from_banking_is_a_protocol_violation() {
		assert!(matches!(amount("1.5"), Ok(v) if v == Usdt::parse_decimal("1.5").unwrap()));
		assert!(matches!(amount("-1"), Err(MoneyLedgerError::Protocol(_))));
	}
}
