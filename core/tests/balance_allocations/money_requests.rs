//! Subscribe and Redeem as a client sends them: retried, raced, refused and listed — through
//! the gRPC handler, on real Postgres and TigerBeetle, with banking's cash in the in-memory
//! money ledger. Skips and fails as the other suites do (see `common`).

use std::{sync::Arc, time::Duration};

use async_trait::async_trait;
use invest_contracts::{
	REFUSAL_CODE_METADATA,
	invest::v1::{self as pb, account_service_server::AccountService, fees_service_server::FeesService, funds_service_server::FundsService},
};
use invest_core::{
	AppState,
	application::{
		allocations as allocations_app,
		book::{self as book_app, BookFeed, BookPorts, PlaceOrderRequest},
		funds as funds_app,
	},
	infrastructure::{book::PgBook, hold_reaper::HoldReaper, redemptions::PgRedemptions, relay::Relay, subscriptions::PgSubscriptions},
	ports::{
		AllocationRegistry, Ledger, LedgerBalance, LedgerError, LedgerTransfer, Opened, PageRequest, PendingCompletion, RedemptionRepository, SubscriptionRepository, UserDirectory,
		UserStanding,
		book::BookStore,
		ledger::HoldingScope,
		money::{Hold, HoldState, MandateOperation, MoneyKey, MoneyLedger, Refusal, ReserveRequest, ScopeId, SubjectRef, UserMandate},
	},
	services::{account::AccountSvc, fees::FeesSvc, funds::FundsSvc},
};
use invest_domain::{
	allocations::{AllocationAccess, AllocationIcon},
	architecture::Gateway,
	balance::{LedgerAccountKey, ServiceId, ValuationId},
	book::{BookPolicy, ClientOrderId, OrderId, OrderKind, OrderState, Price, PriceTimeEngine, Side, Tif},
	error::{DomainError, RefusalCode},
	issuance::{IdempotencyKey, UnitHolder},
	money::{Nav, Shares, Usdt},
	redemptions::{Redemption, RedemptionId},
	request_key::RequestKey,
	subscriptions::{Subscription, SubscriptionId, SubscriptionState},
	users::UserId,
};
use tonic::{Code, Status};
use uuid::Uuid;

use crate::common::{self, Engine, as_caller, operator};

async fn harness() -> Option<Engine> {
	common::engine("money request tests").await
}

fn usdt(decimal: &str) -> Usdt {
	Usdt::parse_decimal(decimal).unwrap()
}

fn shares(decimal: &str) -> Shares {
	Shares::parse_decimal(decimal).unwrap()
}

fn key() -> String {
	Uuid::new_v4().to_string()
}

fn now_unix() -> i64 {
	std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

/// Registered in invest's scope, open, at `invest` access for everyone.
async fn product(h: &Engine) -> ServiceId {
	let service = ServiceId::parse(&format!("req-{}", Uuid::new_v4())).unwrap();
	allocations_app::register(&h.allocations, service.clone(), &ScopeId::invest(), "Requests", "", AllocationIcon::default())
		.await
		.unwrap();
	allocations_app::open(&h.allocations, h.money.as_ref(), &service).await.unwrap();
	h.allocations.set_access(&service, AllocationAccess::Invest).await.unwrap();
	service
}

async fn funded_user(h: &Engine, cash: &str) -> UserId {
	let user = common::active_user(&h.users).await;
	h.money.fund(&ScopeId::invest(), &common::auth_subject(user), usdt(cash));
	user
}

/// `units` of `service` on the ledger, bought at the seed NAV.
async fn holder(h: &Engine, service: &ServiceId, units: &str) -> UserId {
	let user = funded_user(h, units).await;
	subscribe(h, user, service, units, "").await.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	user
}

async fn subscribe(h: &Engine, user: UserId, service: &ServiceId, amount: &str, key: &str) -> Result<pb::Subscription, Status> {
	let request = pb::SubscribeRequest {
		service: service.to_string(),
		amount: amount.into(),
		idempotency_key: key.into(),
	};
	FundsSvc::new(h.app_state()).subscribe(as_caller(user, request)).await.map(|answer| answer.into_inner())
}

async fn redeem(h: &Engine, user: UserId, service: &ServiceId, units: &str, key: &str) -> Result<pb::Redemption, Status> {
	let request = pb::RedeemRequest {
		service: service.to_string(),
		units: units.into(),
		idempotency_key: key.into(),
	};
	FundsSvc::new(h.app_state()).redeem(as_caller(user, request)).await.map(|answer| answer.into_inner())
}

async fn subscriptions(h: &Engine, user: UserId, limit: u32, cursor: &str) -> Result<pb::SubscriptionList, Status> {
	let request = pb::ListSubscriptionsRequest { limit, cursor: cursor.into() };
	FundsSvc::new(h.app_state()).list_subscriptions(as_caller(user, request)).await.map(|answer| answer.into_inner())
}

async fn redemptions(h: &Engine, user: UserId, limit: u32, cursor: &str) -> Result<pb::RedemptionList, Status> {
	let request = pb::ListRedemptionsRequest { limit, cursor: cursor.into() };
	FundsSvc::new(h.app_state()).list_redemptions(as_caller(user, request)).await.map(|answer| answer.into_inner())
}

async fn mark(h: &Engine, service: &ServiceId, aum: &str, by: &str) {
	funds_app::record_valuation(&h.nav, h.ledger.as_ref(), ValuationId::new(), service.clone(), usdt(aum), by)
		.await
		.unwrap();
}

async fn age_marks(h: &Engine, service: &ServiceId) {
	sqlx::query("UPDATE fund_valuations SET posted_at = now() - interval '2 days' WHERE service = $1")
		.bind(service.as_str())
		.execute(&h.pool)
		.await
		.unwrap();
}

fn compartment(h: &Engine, user: UserId) -> Usdt {
	h.money.compartment(&ScopeId::invest(), &common::auth_subject(user))
}

async fn units(h: &Engine, service: &ServiceId, user: UserId) -> Shares {
	Shares::from_base_units(h.ledger.balance(&LedgerAccountKey::UserShares(service.clone(), user)).await.unwrap().posted)
}

/// The refusal's code as it travels, beside the gRPC status it must keep.
fn refusal(status: &Status) -> (Code, &str) {
	(
		status.code(),
		status.metadata().get(REFUSAL_CODE_METADATA).and_then(|word| word.to_str().ok()).unwrap_or("no code"),
	)
}

// ── subscribe, asked again ──────────────────────────────────────────────────

#[tokio::test]
async fn the_same_key_twice_is_one_subscription_and_one_answer() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	let key = key();

	let first = subscribe(&h, user, &service, "40", &key).await.unwrap();
	assert_eq!(first.state, "reserved");
	assert_eq!(subscribe(&h, user, &service, "40", &key).await.unwrap(), first);
	assert_eq!(
		subscribe(&h, user, &service, "40.00", &key.to_uppercase()).await.unwrap(),
		first,
		"one key, one amount, spelled otherwise"
	);

	assert_eq!(compartment(&h, user), usdt("60"), "one hold");
	assert_eq!(h.money.holds_for(&format!("subscription:{}", first.id)).len(), 1);
	assert_eq!(subscriptions(&h, user, 0, "").await.unwrap().subscriptions.len(), 1);
}

/// The replay finds the record wherever the relay has taken it, and none of the gates a new
/// request would meet now stands in its way.
#[tokio::test]
async fn a_retry_after_the_relay_wrote_the_ledger_buys_nothing_more() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	let key = key();
	let first = subscribe(&h, user, &service, "40", &key).await.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	mark(&h, &service, "80", "op").await;
	age_marks(&h, &service).await;
	allocations_app::close(&h.allocations, &service).await.unwrap();

	let again = subscribe(&h, user, &service, "40", &key).await.unwrap();
	assert_eq!((again.id, again.state.as_str(), again.units, again.nav), (first.id, "settled", first.units, first.nav));
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(units(&h, &service, user).await, shares("40"));
	assert_eq!(compartment(&h, user), usdt("60"));
	assert_eq!(
		refusal(&subscribe(&h, user, &service, "40", &self::key()).await.unwrap_err()).1,
		"product_closed",
		"a new request does meet them"
	);
}

/// Two replicas each serving one of two racing requests: the unique index lets one in, and
/// both callers get its record.
#[tokio::test]
async fn two_requests_racing_under_one_key_open_one_subscription() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "1000").await;
	for round in 1..=10 {
		let key = key();
		let (a, b) = tokio::join!(subscribe(&h, user, &service, "10", &key), subscribe(&h, user, &service, "10", &key));
		let (a, b) = (a.unwrap(), b.unwrap());
		assert_eq!(a.id, b.id);
		assert_eq!((a.state.as_str(), b.state.as_str()), ("reserved", "reserved"));
		assert_eq!(subscriptions(&h, user, 0, "").await.unwrap().subscriptions.len(), round);
		assert_eq!(compartment(&h, user), usdt("1000").checked_sub(usdt(&(10 * round).to_string())).unwrap(), "held once");
	}
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(units(&h, &service, user).await, shares("100"), "each minted once");
}

#[tokio::test]
async fn a_key_belongs_to_its_terms_its_user_and_its_operation() {
	let Some(h) = harness().await else { return };
	let (service, other) = (product(&h).await, product(&h).await);
	let (user, stranger) = (funded_user(&h, "100").await, funded_user(&h, "100").await);
	let key = key();
	let first = subscribe(&h, user, &service, "40", &key).await.unwrap();

	for (service, amount) in [(&service, "41"), (&other, "40")] {
		let err = subscribe(&h, user, service, amount, &key).await.unwrap_err();
		assert_eq!(refusal(&err), (Code::AlreadyExists, "idempotency_conflict"));
	}
	assert_eq!(compartment(&h, user), usdt("60"), "a conflict holds nothing");

	let theirs = subscribe(&h, stranger, &service, "7", &key).await.unwrap();
	assert_ne!(theirs.id, first.id, "another user's key is another key");
	assert_eq!(theirs.cash, "7");

	common::drain_to_quiescence(&h.relay, &h.pool).await;
	let redemption = redeem(&h, user, &service, "5", &key).await.unwrap();
	assert_eq!(redemption.units, "5", "Redeem does not read Subscribe's keys");
	let err = redeem(&h, user, &service, "6", &key).await.unwrap_err();
	assert_eq!(refusal(&err), (Code::AlreadyExists, "idempotency_conflict"));
	assert_eq!(redeem(&h, stranger, &service, "2", &key).await.unwrap().units, "2");
}

#[tokio::test]
async fn a_malformed_key_is_refused_and_an_absent_one_is_a_new_request_each_time() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	for bad in ["retry-1", "0f8b6c1e5b0a4c599d570c2f4b1f6f10", "00000000-0000-0000-0000-000000000000"] {
		assert_eq!(
			refusal(&subscribe(&h, user, &service, "10", bad).await.unwrap_err()),
			(Code::InvalidArgument, "invalid_idempotency_key")
		);
		assert_eq!(
			refusal(&redeem(&h, user, &service, "10", bad).await.unwrap_err()),
			(Code::InvalidArgument, "invalid_idempotency_key")
		);
	}
	assert_eq!(compartment(&h, user), usdt("100"));

	let first = subscribe(&h, user, &service, "10", "").await.unwrap();
	let second = subscribe(&h, user, &service, "10", "").await.unwrap();
	assert_ne!(first.id, second.id, "a client older than the key is served as before");
}

/// banking's refusal closes the request: the retry hears it again, and does not buy because
/// the money has arrived meanwhile.
#[tokio::test]
async fn a_refused_subscription_stays_refused_under_its_key() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "5").await;
	let refused = key();
	let first = subscribe(&h, user, &service, "40", &refused).await.unwrap_err();
	assert_eq!(refusal(&first), (Code::FailedPrecondition, "insufficient_funds"));
	h.money.fund(&ScopeId::invest(), &common::auth_subject(user), usdt("100"));
	let again = subscribe(&h, user, &service, "40", &refused).await.unwrap_err();
	assert_eq!((refusal(&again), again.message()), (refusal(&first), first.message()));

	let lost = key();
	h.money.outage("Reserve", 1);
	let first = subscribe(&h, user, &service, "40", &lost).await.unwrap_err();
	assert_eq!(refusal(&first), (Code::Unavailable, "money_unavailable"));
	assert_eq!(
		refusal(&subscribe(&h, user, &service, "40", &lost).await.unwrap_err()),
		refusal(&first),
		"banking is back, the request stays closed"
	);
	assert_eq!(compartment(&h, user), usdt("105"));
	assert_eq!(subscribe(&h, user, &service, "40", &key()).await.unwrap().state, "reserved", "a new key is a new try");
}

/// One accepted and failed later is not a refusal: its state tells how it ended.
#[tokio::test]
async fn a_subscription_that_failed_after_its_hold_is_answered_not_refused() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	let key = key();
	subscribe(&h, user, &service, "40", &key).await.unwrap();
	h.money.refuse("Capture", Refusal::ScopeFrozen);
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	h.money.serve("Capture");
	let again = subscribe(&h, user, &service, "40", &key).await.unwrap();
	assert_eq!((again.state.as_str(), again.failure_reason.as_str()), ("failed", "scope_frozen"));
}

/// The record a request leaves when it is cut off before banking's answer is written.
async fn cut_off(h: &Engine, user: UserId, service: &ServiceId, cash: &str, key: &str) -> Subscription {
	let subscription = Subscription::open(SubscriptionId::new(), user, service.clone(), usdt(cash), Nav::SEED).unwrap();
	let opened = h.subscriptions.open(&subscription, &ScopeId::invest(), Some(RequestKey::parse(key).unwrap())).await.unwrap();
	assert!(matches!(opened, Opened::New));
	subscription
}

#[tokio::test]
async fn a_retry_carries_on_a_subscription_cut_off_before_the_hold() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	let key = key();
	let left = cut_off(&h, user, &service, "40", &key).await;
	let answer = subscribe(&h, user, &service, "40", &key).await.unwrap();
	assert_eq!((answer.id, answer.state.as_str()), (left.id().to_string(), "reserved"));
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(units(&h, &service, user).await, shares("40"));
	assert_eq!(compartment(&h, user), usdt("60"));
}

/// Its price was counted before the cut. Were it honoured later, cutting requests off would
/// be a free option on the old price.
#[tokio::test]
async fn a_cut_off_subscription_is_not_resumed_at_a_price_that_moved_or_behind_a_closed_gate() {
	let Some(h) = harness().await else { return };
	let moved = product(&h).await;
	holder(&h, &moved, "10").await;
	let user = funded_user(&h, "100").await;
	let price = key();
	cut_off(&h, user, &moved, "40", &price).await;
	mark(&h, &moved, "20", "op").await;
	for _ in 0..2 {
		assert_eq!(refusal(&subscribe(&h, user, &moved, "40", &price).await.unwrap_err()), (Code::InvalidArgument, "stale_nav"));
	}

	let closed = product(&h).await;
	let gate = key();
	cut_off(&h, user, &closed, "40", &gate).await;
	allocations_app::close(&h.allocations, &closed).await.unwrap();
	for _ in 0..2 {
		assert_eq!(refusal(&subscribe(&h, user, &closed, "40", &gate).await.unwrap_err()), (Code::InvalidArgument, "product_closed"));
	}
	assert_eq!(compartment(&h, user), usdt("100"), "no cash was asked for");
}

/// Two answers for one hold, the slower one after the relay: it must not settle twice.
#[tokio::test]
async fn an_answer_recorded_late_changes_nothing() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	let key = key();
	let mut slow = cut_off(&h, user, &service, "40", &key).await;
	let mut slower = slow.clone();
	subscribe(&h, user, &service, "40", &key).await.unwrap();
	let hold = h.subscriptions.find_by_id(slow.id()).await.unwrap().unwrap().hold_id.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;

	h.subscriptions.reserved(&mut slow, &hold).await.unwrap();
	h.subscriptions.refused(&mut slower, "money_ledger_unavailable").await.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	let record = h.subscriptions.find_by_id(slow.id()).await.unwrap().unwrap();
	assert_eq!((record.subscription.state(), record.failure_reason), (SubscriptionState::Settled, None));
	assert_eq!(units(&h, &service, user).await, shares("40"));
}

/// The directory while the projection has not caught up with concierge: nobody is known.
struct NobodyKnown;

#[async_trait]
impl UserDirectory for NobodyKnown {
	async fn standing(&self, _: UserId) -> Result<Option<UserStanding>, DomainError> {
		Ok(None)
	}

	async fn token_version(&self, _: UserId) -> Result<Option<u64>, DomainError> {
		Ok(None)
	}

	async fn auth_subject(&self, _: UserId) -> Result<Option<String>, DomainError> {
		Ok(None)
	}
}

/// The handlers of an invest whose projection knows nobody yet.
fn before_the_projection(h: &Engine) -> FundsSvc {
	FundsSvc::new(AppState {
		users: Arc::new(NobodyKnown),
		..h.app_state()
	})
}

/// Reading what a request did is no new deal: a holder the projection shows suspended, or
/// does not know yet, still learns it — and is still refused anything new.
#[tokio::test]
async fn a_recorded_request_is_answered_whatever_the_account_s_standing() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = holder(&h, &service, "40").await;
	h.money.fund(&ScopeId::invest(), &common::auth_subject(user), usdt("100"));
	let (bought, redeemed) = (key(), key());
	let subscription = subscribe(&h, user, &service, "10", &bought).await.unwrap();
	let redemption = redeem(&h, user, &service, "5", &redeemed).await.unwrap();

	let unknown = before_the_projection(&h);
	let buy = |key: &str| pb::SubscribeRequest {
		service: service.to_string(),
		amount: "10".into(),
		idempotency_key: key.into(),
	};
	let sell = |key: &str| pb::RedeemRequest {
		service: service.to_string(),
		units: "5".into(),
		idempotency_key: key.into(),
	};
	assert_eq!(unknown.subscribe(as_caller(user, buy(&bought))).await.unwrap().into_inner(), subscription);
	assert_eq!(unknown.redeem(as_caller(user, sell(&redeemed))).await.unwrap().into_inner(), redemption);
	let pending = (Code::FailedPrecondition, "account_pending");
	assert_eq!(refusal(&unknown.subscribe(as_caller(user, buy(&key()))).await.unwrap_err()), pending);
	assert_eq!(refusal(&unknown.redeem(as_caller(user, sell(&key()))).await.unwrap_err()), pending);

	suspend(&h, user).await;
	assert_eq!(subscribe(&h, user, &service, "10", &bought).await.unwrap(), subscription);
	assert_eq!(redeem(&h, user, &service, "5", &redeemed).await.unwrap(), redemption);
	let suspended = (Code::PermissionDenied, "account_suspended");
	assert_eq!(refusal(&subscribe(&h, user, &service, "10", &key()).await.unwrap_err()), suspended);
	assert_eq!(refusal(&redeem(&h, user, &service, "5", &key()).await.unwrap_err()), suspended);
	assert_eq!(compartment(&h, user), usdt("90"), "nothing new was bought");
	assert_eq!(redemptions(&h, user, 0, "").await.unwrap().redemptions.len(), 1);
}

/// The first request passed the account check, so its record outlives a projection that is
/// behind: closing it would turn a pause into a refusal for good.
#[tokio::test]
async fn a_cut_off_subscription_waits_for_its_account() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	let key = key();
	let left = cut_off(&h, user, &service, "40", &key).await;
	let state = async || h.subscriptions.find_by_id(left.id()).await.unwrap().unwrap().subscription.state();

	let request = pb::SubscribeRequest {
		service: service.to_string(),
		amount: "40".into(),
		idempotency_key: key.clone(),
	};
	let unknown = before_the_projection(&h).subscribe(as_caller(user, request)).await.unwrap_err();
	assert_eq!((refusal(&unknown).1, state().await), ("account_pending", SubscriptionState::Reserving));

	suspend(&h, user).await;
	let suspended = subscribe(&h, user, &service, "40", &key).await.unwrap_err();
	assert_eq!((refusal(&suspended).1, state().await), ("account_suspended", SubscriptionState::Reserving));
	assert_eq!(compartment(&h, user), usdt("100"), "nothing is held meanwhile");

	let active = UserStanding { active: true, permissions: None };
	h.users.record(user, &active, Some(&common::auth_subject(user))).await.unwrap();
	sqlx::query("UPDATE users SET auth_subject = NULL WHERE id = $1").bind(user.raw()).execute(&h.pool).await.unwrap();
	let nameless = subscribe(&h, user, &service, "40", &key).await.unwrap_err();
	assert_eq!((refusal(&nameless).1, state().await), ("account_pending", SubscriptionState::Reserving));

	h.users.record(user, &active, Some(&common::auth_subject(user))).await.unwrap();
	let answer = subscribe(&h, user, &service, "40", &key).await.unwrap();
	assert_eq!((answer.id, answer.state.as_str()), (left.id().to_string(), "reserved"));
	assert_eq!(compartment(&h, user), usdt("60"));
}

// ── the hold of a subscription that failed ──────────────────────────────────

/// banking takes the `Reserve` of `subscription`, whatever invest heard of it.
async fn banking_holds(h: &Engine, subscription: SubscriptionId, user: UserId, cash: &str) -> Hold {
	let request = ReserveRequest {
		scope: ScopeId::invest(),
		auth_subject: common::auth_subject(user),
		amount: usdt(cash),
		ttl_seconds: Some(funds_app::SUBSCRIPTION_HOLD_TTL_SECS),
		key: MoneyKey::parse(&format!("subscription:{subscription}:reserve")).unwrap(),
		subject_ref: SubjectRef::try_new("subscription", subscription.raw()).unwrap(),
	};
	h.money.reserve(&request).await.unwrap()
}

/// The three ways a subscription is closed while banking holds, or is about to hold, its
/// cash. The one that is still to settle keeps its hold.
#[tokio::test]
async fn the_cash_of_a_failed_subscription_comes_back_without_waiting_for_the_ttl() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	holder(&h, &service, "10").await;
	let user = funded_user(&h, "100").await;

	// banking's answer was lost.
	h.money.outage("Reserve", 1);
	subscribe(&h, user, &service, "10", &key()).await.unwrap_err();
	let lost = subscriptions(&h, user, 1, "").await.unwrap().subscriptions.remove(0);
	assert_eq!(lost.state, "failed");
	let lost = SubscriptionId::from_raw(Uuid::parse_str(&lost.id).unwrap());
	let mut holds = vec![banking_holds(&h, lost, user, "10").await];

	let live = subscribe(&h, user, &service, "20", &key()).await.unwrap();

	// The request was cut off after banking held the cash, and the price moved.
	let moved = key();
	let cut = cut_off(&h, user, &service, "10", &moved).await;
	holds.push(banking_holds(&h, cut.id(), user, "10").await);
	// The first request still waits for banking while a retry closes its record.
	let waiting = key();
	let mut first = cut_off(&h, user, &service, "10", &waiting).await;
	mark(&h, &service, "20", "op").await;
	for key in [&moved, &waiting] {
		assert_eq!(refusal(&subscribe(&h, user, &service, "10", key).await.unwrap_err()).1, "stale_nav");
	}
	let late = banking_holds(&h, first.id(), user, "10").await;
	h.subscriptions.reserved(&mut first, &late.id).await.unwrap();
	holds.push(late);
	assert_eq!(compartment(&h, user), usdt("50"));

	let reaper = HoldReaper::new(
		h.money.clone(),
		Arc::new(PgBook::new(h.pool.clone())),
		Arc::new(PgSubscriptions::new(h.pool.clone())),
		Duration::from_secs(900),
	);
	assert_eq!(reaper.reap(now_unix()).await.unwrap(), 3);
	for hold in &holds {
		assert_eq!(h.money.hold(&hold.scope, &hold.id).await.unwrap().state, HoldState::Voided);
	}
	assert_eq!(compartment(&h, user), usdt("80"), "only the live subscription's cash is held");
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(
		subscriptions(&h, user, 0, "").await.unwrap().subscriptions.iter().find(|s| s.id == live.id).unwrap().state,
		"settled"
	);
	assert_eq!(units(&h, &service, user).await, shares("20"));
}

// ── redeem, asked again ─────────────────────────────────────────────────────

/// The whole holding, so a retry that counted units first would be refused for the very
/// units the first request claimed.
#[tokio::test]
async fn the_same_key_twice_is_one_redemption() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = holder(&h, &service, "40").await;
	let key = key();
	let first = redeem(&h, user, &service, "40", &key).await.unwrap();
	assert_eq!(first.state, "settling");
	assert_eq!(redeem(&h, user, &service, "40.0", &key).await.unwrap(), first);

	common::drain_to_quiescence(&h.relay, &h.pool).await;
	let after = redeem(&h, user, &service, "40", &key).await.unwrap();
	assert_eq!((after.id, after.state.as_str()), (first.id, "completed"), "the ledger holds none of the units now");
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(compartment(&h, user), usdt("40"), "paid once");
	assert_eq!(redemptions(&h, user, 0, "").await.unwrap().redemptions.len(), 1);
}

#[tokio::test]
async fn two_redemptions_racing_under_one_key_open_one() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = holder(&h, &service, "100").await;
	for round in 1..=10 {
		let key = key();
		let (a, b) = tokio::join!(redeem(&h, user, &service, "10", &key), redeem(&h, user, &service, "10", &key));
		assert_eq!(a.unwrap().id, b.unwrap().id);
		assert_eq!(redemptions(&h, user, 0, "").await.unwrap().redemptions.len(), round);
	}
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(compartment(&h, user), usdt("100"));
	assert_eq!(units(&h, &service, user).await, Shares::ZERO);
}

/// The units lock is per product, so only the unique index stands between these two.
#[tokio::test]
async fn one_key_racing_for_two_products_redeems_from_one() {
	let Some(h) = harness().await else { return };
	let (one, two) = (product(&h).await, product(&h).await);
	let user = holder(&h, &one, "50").await;
	h.money.fund(&ScopeId::invest(), &common::auth_subject(user), usdt("50"));
	subscribe(&h, user, &two, "50", "").await.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	for round in 1..=10 {
		let key = key();
		let (a, b) = tokio::join!(redeem(&h, user, &one, "1", &key), redeem(&h, user, &two, "1", &key));
		let refused = match (a, b) {
			(Ok(_), Err(refused)) | (Err(refused), Ok(_)) => refused,
			both => panic!("one of the two must win: {both:?}"),
		};
		assert_eq!(refusal(&refused), (Code::AlreadyExists, "idempotency_conflict"));
		assert_eq!(redemptions(&h, user, 0, "").await.unwrap().redemptions.len(), round);
	}
}

// ── what is free and what is committed ──────────────────────────────────────

async fn open_book(h: &Engine, book: &PgBook, service: &ServiceId) {
	let policy = BookPolicy::try_new(true, 0, BookPolicy::DEFAULT_PRICE_TICK, BookPolicy::DEFAULT_LOT_SIZE, 500, true).unwrap();
	book_app::set_policy(&h.allocations, book, service, policy).await.unwrap();
}

async fn order(h: &Engine, book: &PgBook, user: UserId, service: &ServiceId, side: Side, size: &str) -> Result<Uuid, DomainError> {
	let ports = BookPorts {
		allocations: &h.allocations,
		ledger: h.ledger.as_ref(),
		money: h.money.as_ref(),
		nav: &h.nav,
		store: book,
		engine: &PriceTimeEngine,
		users: &h.users,
		relay: &h.notify,
		feed: &BookFeed::new(),
	};
	let request = PlaceOrderRequest {
		service: service.clone(),
		side,
		kind: OrderKind::Limit,
		tif: Tif::Gtc,
		price: Some(Price::parse_decimal("5").unwrap()),
		size: shares(size),
		client_order_id: ClientOrderId::parse(&key()).unwrap(),
	};
	book_app::place_order(&ports, user, request).await.map(|record| record.order.id().raw())
}

#[tokio::test]
async fn a_resting_sell_and_a_pending_redemption_are_committed_not_free() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = holder(&h, &service, "125").await;
	let book = PgBook::new(h.pool.clone());
	open_book(&h, &book, &service).await;
	let position = async || {
		let request = pb::GetPositionRequest { service: service.to_string() };
		let view = FundsSvc::new(h.app_state()).get_position(as_caller(user, request)).await.unwrap().into_inner();
		(view.units_free, view.units_committed, view.units, view.units_in_orders)
	};
	let is = |free: &str, committed: &str, held: &str, booked: &str| (free.to_owned(), committed.to_owned(), held.to_owned(), booked.to_owned());
	assert_eq!(position().await, is("125", "0", "125", "0"));

	order(&h, &book, user, &service, Side::Sell, "25").await.unwrap();
	assert_eq!(position().await, is("100", "25", "125", "0"), "spoken for before the relay moves them");
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(position().await, is("100", "25", "100", "25"));

	// Worth more than the product's account holds, so it waits in the queue.
	mark(&h, &service, "1250", "op").await;
	assert_eq!(redeem(&h, user, &service, "65", &key()).await.unwrap().state, "queued");
	assert_eq!(position().await, is("35", "90", "100", "25"), "before the relay reserves the burn");
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(position().await, is("35", "90", "100", "25"));

	assert_eq!(
		refusal(&redeem(&h, user, &service, "36", &key()).await.unwrap_err()).1,
		"insufficient_units",
		"the gate agrees with the figure"
	);
	assert!(matches!(
		order(&h, &book, user, &service, Side::Sell, "36").await.unwrap_err(),
		DomainError::Refused {
			code: RefusalCode::InsufficientUnits,
			..
		}
	));
	redeem(&h, user, &service, "35", &key()).await.unwrap();
	assert_eq!(position().await, is("0", "125", "100", "25"));
}

/// Both spend the same units, and the ledger shows them free until the relay runs. The
/// bidder must not pay for that: a sell nobody can deliver would take the bid with it.
#[tokio::test]
async fn units_a_redemption_claims_cannot_be_sold() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = holder(&h, &service, "40").await;
	let bidder = funded_user(&h, "1000").await;
	let book = PgBook::new(h.pool.clone());
	open_book(&h, &book, &service).await;
	let bid = order(&h, &book, bidder, &service, Side::Buy, "40").await.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;

	redeem(&h, user, &service, "30", &key()).await.unwrap();
	let refused = |answer: Result<Uuid, DomainError>| {
		matches!(
			answer,
			Err(DomainError::Refused {
				code: RefusalCode::InsufficientUnits,
				..
			})
		)
	};
	assert!(refused(order(&h, &book, user, &service, Side::Sell, "11").await), "before the relay reserves the burn");
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert!(refused(order(&h, &book, user, &service, Side::Sell, "11").await), "after it");

	let bid = book.find_order(OrderId::from_raw(bid)).await.unwrap().unwrap().order;
	assert_eq!((bid.state(), bid.filled()), (OrderState::Open, Shares::ZERO));
	order(&h, &book, user, &service, Side::Sell, "10").await.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	assert_eq!(units(&h, &service, bidder).await, shares("10"), "the units left are sold");
}

#[tokio::test]
async fn a_redemption_and_a_sell_racing_for_the_same_units_never_both_win() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let book = PgBook::new(h.pool.clone());
	open_book(&h, &book, &service).await;
	for _ in 0..10 {
		let user = holder(&h, &service, "10").await;
		let key = key();
		let (redeemed, sold) = tokio::join!(redeem(&h, user, &service, "10", &key), order(&h, &book, user, &service, Side::Sell, "10"));
		assert!(redeemed.is_ok() != sold.is_ok(), "{redeemed:?} and {sold:?}");
		common::drain_to_quiescence(&h.relay, &h.pool).await;
	}
}

/// A ledger whose relay catches up right behind each balance it reads.
struct RelayBehindTheRead {
	ledger: Arc<dyn Ledger>,
	relay: Relay,
}

impl Gateway for RelayBehindTheRead {}

#[async_trait]
impl Ledger for RelayBehindTheRead {
	async fn ensure_account(&self, key: &LedgerAccountKey) -> Result<(), LedgerError> {
		self.ledger.ensure_account(key).await
	}

	async fn balance(&self, key: &LedgerAccountKey) -> Result<LedgerBalance, LedgerError> {
		let read = self.ledger.balance(key).await;
		self.relay.drain().await;
		read
	}

	async fn transfer_exists(&self, id: u128) -> Result<bool, LedgerError> {
		self.ledger.transfer_exists(id).await
	}

	async fn post(&self, transfer: &LedgerTransfer) -> Result<(), LedgerError> {
		self.ledger.post(transfer).await
	}

	async fn post_linked(&self, transfers: &[LedgerTransfer]) -> Result<(), LedgerError> {
		self.ledger.post_linked(transfers).await
	}

	async fn reserve(&self, transfer: &LedgerTransfer) -> Result<(), LedgerError> {
		self.ledger.reserve(transfer).await
	}

	async fn complete(&self, completion: &PendingCompletion) -> Result<(), LedgerError> {
		self.ledger.complete(completion).await
	}

	async fn share_holdings(&self, scope: &HoldingScope) -> Result<Vec<(LedgerAccountKey, u128)>, LedgerError> {
		self.ledger.share_holdings(scope).await
	}
}

/// The claim leaves the outbox and reaches the ledger between the gate's two reads.
#[tokio::test]
async fn a_claim_the_relay_applies_while_units_are_counted_is_not_lost() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = holder(&h, &service, "10").await;
	let ledger = Arc::new(RelayBehindTheRead {
		ledger: h.ledger.clone(),
		relay: Relay::new(h.pool.clone(), h.ledger.clone(), h.money.clone(), h.notify.clone()),
	});
	let redemption = || Redemption::request(RedemptionId::new(), user, service.clone(), shares("10")).unwrap();
	h.redemptions.open(&mut redemption(), None).await.unwrap();

	let second = PgRedemptions::new(h.pool.clone(), ledger).open(&mut redemption(), None).await;
	assert!(
		matches!(
			second,
			Err(DomainError::Refused {
				code: RefusalCode::InsufficientUnits,
				..
			})
		),
		"{second:?}"
	);
}

// ── pages ───────────────────────────────────────────────────────────────────

/// Rows written in one instant have no order but their ids; a page must still split them.
#[tokio::test]
async fn pages_neither_repeat_nor_lose_a_row() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	for _ in 0..5 {
		subscribe(&h, user, &service, "10", &key()).await.unwrap();
	}
	sqlx::query("UPDATE subscriptions SET created_at = '2026-01-01T00:00:00Z' WHERE user_id = $1")
		.bind(user.raw())
		.execute(&h.pool)
		.await
		.unwrap();
	let whole = subscriptions(&h, user, 0, "").await.unwrap();
	assert_eq!((whole.subscriptions.len(), whole.next_cursor.as_str()), (5, ""));

	let mut seen = Vec::new();
	let mut cursor = String::new();
	for expected in [2, 2, 1] {
		let page = subscriptions(&h, user, 2, &cursor).await.unwrap();
		assert_eq!(page.subscriptions.len(), expected);
		seen.extend(page.subscriptions);
		cursor = page.next_cursor;
		// A row at the head after the first page moves nothing under the reader.
		if seen.len() == 2 {
			subscribe(&h, user, &service, "1", &key()).await.unwrap();
		}
	}
	assert_eq!(cursor, "", "the last page says so");
	assert_eq!(seen, whole.subscriptions);
	assert_eq!(subscriptions(&h, user, 6, "").await.unwrap().next_cursor, "", "a page the list ends on exactly has no next");
	assert!(subscriptions(&h, UserId::new(), 0, "").await.unwrap().subscriptions.is_empty(), "an empty list is no error");
}

#[tokio::test]
async fn a_cursor_of_another_list_or_user_is_refused() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let (user, stranger) = (holder(&h, &service, "10").await, holder(&h, &service, "10").await);
	for _ in 0..2 {
		redeem(&h, user, &service, "1", &key()).await.unwrap();
		redeem(&h, stranger, &service, "1", &key()).await.unwrap();
	}
	let theirs = redemptions(&h, stranger, 1, "").await.unwrap().next_cursor;
	assert!(!theirs.is_empty());
	for cursor in [theirs.as_str(), "page-2", &key()] {
		assert_eq!(refusal(&redemptions(&h, user, 1, cursor).await.unwrap_err()), (Code::InvalidArgument, "invalid_cursor"));
		assert_eq!(refusal(&subscriptions(&h, user, 1, cursor).await.unwrap_err()), (Code::InvalidArgument, "invalid_cursor"));
	}
	let next = redemptions(&h, user, 1, "").await.unwrap().next_cursor;
	assert_eq!(redemptions(&h, user, 1, &next).await.unwrap().redemptions.len(), 1);
}

/// The queue is the list whose rows leave it, so its cursor outlives its row.
#[tokio::test]
async fn the_redemption_queue_pages_oldest_first_past_a_row_that_left_it() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = holder(&h, &service, "10").await;
	mark(&h, &service, "10000", "op").await;
	let mut mine = Vec::new();
	for _ in 0..4 {
		mine.push(redeem(&h, user, &service, "1", &key()).await.unwrap().id);
	}
	let admin = operator(&h).await;
	let page = async |cursor: String| {
		let request = pb::ListRedemptionQueueRequest { limit: 2, cursor };
		FundsSvc::new(h.app_state())
			.list_redemption_queue(as_caller(admin, request))
			.await
			.map(|answer| answer.into_inner())
	};
	let mut listed = Vec::new();
	let mut cursor = Some(String::new());
	while let Some(from) = cursor {
		let queue = page(from).await.unwrap();
		listed.extend(queue.items.into_iter().map(|item| item.redemption_id));
		cursor = Some(queue.next_cursor).filter(|next| !next.is_empty());
	}
	listed.retain(|id| mine.contains(id));
	assert_eq!(listed, mine, "oldest first, each once");

	let gone = Uuid::parse_str(&mine[1]).unwrap();
	h.redemptions.cancel(invest_domain::redemptions::RedemptionId::from_raw(gone)).await.unwrap();
	let after = page(mine[1].clone()).await.unwrap();
	assert_eq!(after.items.iter().map(|item| item.redemption_id.clone()).collect::<Vec<_>>(), mine[2..]);
	assert_eq!(refusal(&page(key()).await.unwrap_err()), (Code::InvalidArgument, "invalid_cursor"));
}

#[tokio::test]
async fn the_fee_statement_pages_for_the_holder_and_for_the_operator() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = common::active_user(&h.users).await;
	for owner in [user, user, user, common::active_user(&h.users).await] {
		sqlx::query(
			"INSERT INTO fee_assessments (id, user_id, service, trigger_kind, nav, management, performance, debt_opening, charged_units, charged_cash, debt_carried, high_water_mark) \
			 VALUES ($1, $2, $3, 'period', '1', '0', '0', '0', '0', '0', '0', '1')",
		)
		.bind(Uuid::new_v4())
		.bind(owner.raw())
		.bind(service.as_str())
		.execute(&h.pool)
		.await
		.unwrap();
	}
	let fees = FeesSvc::new(h.app_state());
	let own = async |cursor: &str| {
		let request = pb::ListFeeAssessmentsRequest { limit: 2, cursor: cursor.into() };
		fees.list_fee_assessments(as_caller(user, request)).await.map(|answer| answer.into_inner())
	};
	let first = own("").await.unwrap();
	assert_eq!(first.next_cursor, first.assessments[1].id);
	let last = own(&first.next_cursor).await.unwrap();
	assert_eq!((last.assessments.len(), last.next_cursor.as_str()), (1, ""), "three of the holder's own, not the fund's four");

	let admin = operator(&h).await;
	let all = async |cursor: &str| {
		let request = pb::ListFundFeeAssessmentsRequest {
			service: service.to_string(),
			limit: 3,
			cursor: cursor.into(),
		};
		fees.list_fund_fee_assessments(as_caller(admin, request)).await.map(|answer| answer.into_inner())
	};
	let first = all("").await.unwrap();
	assert_eq!((first.assessments.len(), all(&first.next_cursor).await.unwrap().assessments.len()), (3, 1));
	for refused in [own(&key()).await, all(&key()).await] {
		assert_eq!(refusal(&refused.unwrap_err()), (Code::InvalidArgument, "invalid_cursor"));
	}
}

#[tokio::test]
async fn orders_and_fills_page_newest_first() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let seller = holder(&h, &service, "10").await;
	let buyer = funded_user(&h, "1000").await;
	let book = PgBook::new(h.pool.clone());
	open_book(&h, &book, &service).await;
	let early = funded_user(&h, "1000").await;
	let first_seller = holder(&h, &service, "1").await;
	order(&h, &book, first_seller, &service, Side::Sell, "1").await.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	order(&h, &book, early, &service, Side::Buy, "1").await.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	let mut placed = Vec::new();
	for _ in 0..3 {
		placed.push(order(&h, &book, seller, &service, Side::Sell, "1").await.unwrap());
		common::drain_to_quiescence(&h.relay, &h.pool).await;
		order(&h, &book, buyer, &service, Side::Buy, "1").await.unwrap();
		common::drain_to_quiescence(&h.relay, &h.pool).await;
	}
	placed.reverse();
	let request = |cursor: String| PageRequest::parse(2, &cursor).unwrap();
	let first = book_app::list_order_history(&book, seller, Some(&service), &request(String::new())).await.unwrap();
	let last = book_app::list_order_history(&book, seller, None, &request(first.next_cursor())).await.unwrap();
	assert_eq!(first.items.iter().chain(&last.items).map(|record| record.order.id().raw()).collect::<Vec<_>>(), placed);
	assert_eq!(last.next, None);

	let first = book_app::list_user_trades(&book, buyer, None, &request(String::new())).await.unwrap();
	let last = book_app::list_user_trades(&book, buyer, None, &request(first.next_cursor())).await.unwrap();
	let mut trades: Vec<_> = first.items.iter().chain(&last.items).map(|fill| fill.trade.trade.id).collect();
	assert_eq!((first.items.len(), last.items.len(), last.next), (2, 1, None));
	trades.dedup();
	assert_eq!(trades.len(), 3);

	// Both have older rows of their own, which a cursor taken at its word would list.
	let newest_buy = book_app::list_order_history(&book, buyer, None, &request(String::new())).await.unwrap().items[0].order.id();
	let someone_elses_order = request(newest_buy.to_string());
	let someone_elses_fill = request(first.items[0].trade.trade.id.to_string());
	for refused in [
		book_app::list_order_history(&book, seller, None, &someone_elses_order).await.err(),
		book_app::list_user_trades(&book, early, None, &someone_elses_fill).await.err(),
	] {
		assert!(matches!(
			refused,
			Some(DomainError::Refused {
				code: RefusalCode::InvalidCursor,
				..
			})
		));
	}
}

// ── every other refusal, by its code ────────────────────────────────────────

#[tokio::test]
async fn each_refusal_of_a_subscription_has_its_code() {
	let Some(h) = harness().await else { return };
	let user = funded_user(&h, "100").await;
	let mut got = Vec::new();

	let locked = product(&h).await;
	h.allocations.set_access(&locked, AllocationAccess::View).await.unwrap();
	got.push((subscribe(&h, user, &locked, "10", &key()).await, Code::FailedPrecondition, "access_required"));

	let small = product(&h).await;
	sqlx::query("UPDATE allocations SET unit_cap = '1' WHERE service = $1")
		.bind(small.as_str())
		.execute(&h.pool)
		.await
		.unwrap();
	got.push((subscribe(&h, user, &small, "10", &key()).await, Code::InvalidArgument, "capacity_exceeded"));

	let dear = product(&h).await;
	holder(&h, &dear, "1").await;
	mark(&h, &dear, "10000000000000", "op").await;
	got.push((subscribe(&h, user, &dear, "0.000001", &key()).await, Code::InvalidArgument, "below_minimum"));
	age_marks(&h, &dear).await;
	got.push((subscribe(&h, user, &dear, "10", &key()).await, Code::InvalidArgument, "stale_nav"));

	let service = product(&h).await;
	for (refused, code) in [
		(Refusal::MandateRequired, "mandate_required"),
		(Refusal::MandateCap, "mandate_cap"),
		(Refusal::UserFrozen, "user_frozen"),
		(Refusal::ScopeFrozen, "scope_frozen"),
		(Refusal::ScopeClosed, "scope_closed"),
		(Refusal::NotGranted, "not_granted"),
		(Refusal::Other("fee_route_unavailable".into()), "money_refused"),
	] {
		h.money.refuse("Reserve", refused);
		got.push((subscribe(&h, user, &service, "10", &key()).await, Code::FailedPrecondition, code));
		h.money.serve("Reserve");
	}
	got.push((subscribe(&h, UserId::new(), &service, "10", &key()).await, Code::FailedPrecondition, "account_pending"));
	suspend(&h, user).await;
	got.push((subscribe(&h, user, &service, "10", &key()).await, Code::PermissionDenied, "account_suspended"));

	for (answer, status, code) in got {
		assert_eq!(refusal(&answer.unwrap_err()), (status, code));
	}
	assert_eq!(compartment(&h, user), usdt("100"));
}

async fn suspend(h: &Engine, user: UserId) {
	let standing = invest_core::ports::users::UserStanding { active: false, permissions: None };
	h.users.record(user, &standing, Some(&common::auth_subject(user))).await.unwrap();
}

#[tokio::test]
async fn each_refusal_of_a_redemption_has_its_code() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = holder(&h, &service, "10").await;
	let mut got = vec![(redeem(&h, user, &service, "11", &key()).await, Code::InvalidArgument, "insufficient_units")];

	mark(&h, &service, "0.000001", "op").await;
	got.push((redeem(&h, user, &service, "0.000000000000000001", &key()).await, Code::InvalidArgument, "below_minimum"));
	assert!(redemptions(&h, user, 0, "").await.unwrap().redemptions.is_empty(), "no unit was locked for nothing");
	age_marks(&h, &service).await;
	got.push((redeem(&h, user, &service, "1", &key()).await, Code::InvalidArgument, "stale_nav"));
	mark(&h, &service, "10", &user.to_string()).await;
	got.push((redeem(&h, user, &service, "1", &key()).await, Code::FailedPrecondition, "valuation_cooldown"));

	let in_kind = product(&h).await;
	let mint = invest_core::application::issuance::IssueUnitsRequest {
		service: in_kind.clone(),
		holder: UnitHolder::User(user),
		units: shares("5"),
		cost_basis: None,
		idempotency_key: IdempotencyKey::parse(&key()).unwrap(),
	};
	invest_core::application::issuance::issue_units(&h.fund_ports(), &h.issuances, &h.users, mint, now_unix())
		.await
		.unwrap();
	common::drain_to_quiescence(&h.relay, &h.pool).await;
	got.push((redeem(&h, user, &in_kind, "1", &key()).await, Code::FailedPrecondition, "not_redeemable"));

	let draft = ServiceId::parse(&format!("req-{}", Uuid::new_v4())).unwrap();
	allocations_app::register(&h.allocations, draft.clone(), &ScopeId::invest(), "Draft", "", AllocationIcon::default())
		.await
		.unwrap();
	got.push((redeem(&h, user, &draft, "1", &key()).await, Code::InvalidArgument, "product_closed"));

	for (answer, status, code) in got {
		assert_eq!(refusal(&answer.unwrap_err()), (status, code));
	}
}

// ── the invest account ──────────────────────────────────────────────────────

/// From no mandate to a purchase: the account is unreadable, the mandate is asked for once
/// however often the request is sent, and once granted the balance follows the holds.
#[tokio::test]
async fn the_invest_account_opens_with_the_mandate_and_follows_the_holds() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "100").await;
	let accounts = AccountSvc::new(h.app_state());
	let read = async || accounts.get_my_account(as_caller(user, pb::GetMyAccountRequest::default())).await.unwrap().into_inner();

	let before = read().await;
	assert_eq!((before.mandate_ready, before.balance), (false, None));
	assert_eq!((before.account_scope.as_str(), before.no_access), ("invest", false));
	let terms = before.terms.unwrap();
	assert_eq!((terms.operations, terms.cap_per_op.as_str()), (vec!["reserve".to_owned(), "book_fill".to_owned()], "1000"));

	let ask = async |idempotency_key: &str| {
		let request = pb::RequestMandateRequest {
			idempotency_key: idempotency_key.into(),
		};
		accounts.request_mandate(as_caller(user, request)).await.map(tonic::Response::into_inner)
	};
	let asked = ask(&key()).await.unwrap();
	assert_eq!(ask(&key()).await.unwrap(), asked, "a new key is not a new request at banking");
	assert_eq!(refusal(&ask("").await.unwrap_err()), (Code::InvalidArgument, "invalid_idempotency_key"));

	let mandate = UserMandate {
		id: "m-1".into(),
		operations: MandateOperation::REQUESTED.to_vec(),
		cap_per_op: usdt("1000"),
		cap_24h: usdt("5000"),
		cap_outstanding: usdt("5000"),
		used_24h: Usdt::ZERO,
		outstanding: Usdt::ZERO,
		expires_at: None,
	};
	h.money.grant_mandate(&ScopeId::invest(), &common::auth_subject(user), mandate);
	subscribe(&h, user, &service, "30", &key()).await.unwrap();
	let after = read().await;
	assert!(after.mandate_ready);
	let balance = after.balance.unwrap();
	assert_eq!((balance.available.as_str(), balance.held.as_str()), ("70", "30"));
	assert_eq!(balance.mandate.unwrap().expires_at, 0);
}

/// The account shown for a product is the one its purchase draws on, whatever the invest account
/// holds; a scope invest has no grant in is not shown as empty.
#[tokio::test]
async fn a_product_of_another_scope_shows_the_account_it_draws_on() {
	let Some(h) = harness().await else { return };
	let sa = ScopeId::parse("sa").unwrap();
	let service = ServiceId::parse(&format!("req-{}", Uuid::new_v4())).unwrap();
	allocations_app::register(&h.allocations, service.clone(), &sa, "Requests", "", AllocationIcon::default())
		.await
		.unwrap();
	allocations_app::open(&h.allocations, h.money.as_ref(), &service).await.unwrap();
	h.allocations.set_access(&service, AllocationAccess::Invest).await.unwrap();
	let user = funded_user(&h, "100").await;
	h.money.fund(&sa, &common::auth_subject(user), usdt("7"));
	let accounts = AccountSvc::new(h.app_state());
	let read = async |service: &ServiceId| {
		let request = pb::GetMyAccountRequest { service: service.to_string() };
		accounts.get_my_account(as_caller(user, request)).await.map(tonic::Response::into_inner)
	};

	let before = read(&service).await.unwrap();
	assert_eq!((before.account_scope.as_str(), before.mandate_ready, before.balance), ("sa", false, None));
	assert_eq!(before.terms, None, "invest asks for no mandate in another scope");
	assert_eq!(read(&product(&h).await).await.unwrap().account_scope, "invest");

	let mandate = UserMandate {
		id: "m-sa".into(),
		operations: MandateOperation::REQUESTED.to_vec(),
		cap_per_op: usdt("1000"),
		cap_24h: usdt("5000"),
		cap_outstanding: usdt("5000"),
		used_24h: Usdt::ZERO,
		outstanding: Usdt::ZERO,
		expires_at: None,
	};
	h.money.grant_mandate(&sa, &common::auth_subject(user), mandate);
	subscribe(&h, user, &service, "3", &key()).await.unwrap();
	let after = read(&service).await.unwrap();
	assert!(after.mandate_ready);
	let balance = after.balance.unwrap();
	assert_eq!((balance.available.as_str(), balance.held.as_str()), ("4", "3"));
	assert_eq!(compartment(&h, user), usdt("100"), "the invest account is untouched");

	h.money.refuse("GetUserBalance", Refusal::NotGranted);
	let unknown = read(&service).await.unwrap();
	assert_eq!((unknown.account_scope.as_str(), unknown.no_access, unknown.balance), ("sa", true, None));
	h.allocations.set_access(&service, AllocationAccess::Hidden).await.unwrap();
	let stranger = common::active_user(&h.users).await;
	let request = pb::GetMyAccountRequest { service: service.to_string() };
	let hidden = accounts.get_my_account(as_caller(stranger, request)).await.unwrap_err();
	assert_eq!(hidden.code(), Code::NotFound);
}

/// A short invest account is refused as such; nothing makes up the difference.
#[tokio::test]
async fn a_purchase_past_the_invest_account_is_insufficient_funds() {
	let Some(h) = harness().await else { return };
	let service = product(&h).await;
	let user = funded_user(&h, "10").await;
	let refused = subscribe(&h, user, &service, "11", &key()).await.unwrap_err();
	assert_eq!(refusal(&refused), (Code::FailedPrecondition, "insufficient_funds"));
	assert_eq!(compartment(&h, user), usdt("10"));
}
