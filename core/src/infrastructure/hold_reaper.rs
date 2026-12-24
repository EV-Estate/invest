//! Hold reaper — gives back cash held in banking for something that will never spend it.
//!
//! Every [`REAP_INTERVAL`] it lists the active holds invest placed and voids two kinds:
//!
//! - **A buy that never became an order.** A buy places its hold (`Reserve`, subject
//!   `book_order:<order id>`) before the order row is written. If the answer to `Reserve` is
//!   lost and the user never retries with the same client order id, the hold has no order, no
//!   TTL and nobody who would release it. Voided once it is older than the configured age and
//!   has no order row.
//! - **A subscription that failed.** Its row is written before the hold is asked for (subject
//!   `subscription:<id>`), and can be closed while banking still holds the cash or is yet to
//!   hold it: the answer was lost or came late, or a retry closed a request that was cut off.
//!   The hold's TTL would return the cash too, but only after an hour of counting against the
//!   mandate's caps. Voided when the row says `failed`.
//!
//! ## Why it is safe to void
//!
//! - **An order's age.** A placement takes milliseconds between its `Reserve` and its order
//!   row; the age floor (at least a minute, enforced at boot) is orders of magnitude above
//!   that, so a hold that is still being placed is never old enough to be taken. The age is
//!   banking's own `created_at` — a clock this process keeps would restart with every deploy
//!   and forget how long a hold had stood.
//! - **A subscription's state.** `failed` is terminal and nothing captures after it, so its
//!   hold needs no age. In every other state the hold is still to be captured, or a retry may
//!   still take it up, and it is left alone.
//! - **Re-check.** The row is looked up for each hold right before its `Void`, not once per
//!   pass, so a row that landed after the list is respected.
//! - **Idempotency.** The `Void` key is `reap:<hold id>`: a repeat after a lost answer is
//!   banking's original result. A voided hold leaves the list, so the next pass does not see
//!   it again.
//!
//! A failure never stops the loop: a failed list is warned and retried next tick, a failed
//! lookup or `Void` skips that hold only, and it is picked up again on the next pass.

use std::{sync::Arc, time::Duration};

use invest_domain::{
	book::OrderId,
	subscriptions::{SubscriptionId, SubscriptionState},
};
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};
use uuid::Uuid;

use super::now_unix;
use crate::ports::{
	book::OrderPresence,
	money::{Hold, HoldState, MoneyKey, MoneyLedger, MoneyLedgerError, SubjectRef, VoidRequest},
	subscriptions::SubscriptionStates,
};

/// How often the reaper looks. The age floor is a minute, so a tick of the same size finds
/// an orphan at most one floor late.
const REAP_INTERVAL: Duration = Duration::from_secs(60);

/// The subject kinds of the holds it looks at (`SubjectRef::try_new(kind, id)`).
const BOOK_ORDER: &str = "book_order";
const SUBSCRIPTION: &str = "subscription";

pub struct HoldReaper {
	money: Arc<dyn MoneyLedger>,
	orders: Arc<dyn OrderPresence>,
	subscriptions: Arc<dyn SubscriptionStates>,
	/// An order's hold younger than this is left alone.
	after: Duration,
}

impl HoldReaper {
	pub fn new(money: Arc<dyn MoneyLedger>, orders: Arc<dyn OrderPresence>, subscriptions: Arc<dyn SubscriptionStates>, after: Duration) -> Self {
		Self {
			money,
			orders,
			subscriptions,
			after,
		}
	}

	pub async fn run(self, shutdown: CancellationToken) {
		info!(
			"hold reaper: voiding the holds of failed subscriptions, and order-less buy holds older than {:?}, every {REAP_INTERVAL:?}",
			self.after
		);
		loop {
			match self.reap(now_unix()).await {
				Ok(voided) if voided > 0 => info!(voided, "hold reaper: voided holds nothing will spend"),
				Ok(_) => {}
				Err(err) => warn!("hold reaper: could not list holds (will retry): {err}"),
			}
			tokio::select! {
				() = shutdown.cancelled() => return,
				() = tokio::time::sleep(REAP_INTERVAL) => {},
			}
		}
	}

	/// One pass at `now` (unix seconds): the number of holds voided. Only a list can fail
	/// the pass, and not the other list with it; a hold that cannot be checked or voided is
	/// warned and left for the next one.
	pub async fn reap(&self, now: i64) -> Result<u32, MoneyLedgerError> {
		let orders = self.reap_orders(now).await;
		let subscriptions = self.reap_subscriptions().await;
		let voided = orders? + subscriptions?;
		debug!(voided, "hold reaper: pass done");
		Ok(voided)
	}

	async fn reap_orders(&self, now: i64) -> Result<u32, MoneyLedgerError> {
		let after = i64::try_from(self.after.as_secs()).unwrap_or(i64::MAX);
		let mut voided = 0;
		for (hold, order) in self.active_holds(BOOK_ORDER).await? {
			// 0 is "banking did not say": the age is unknown, and an unknown age is not old.
			if hold.created_at <= 0 || now.saturating_sub(hold.created_at) < after {
				continue;
			}
			match self.orders.order_exists(OrderId::from_raw(order)).await {
				Ok(false) => voided += u32::from(self.void(&hold, BOOK_ORDER, order).await),
				Ok(true) => {}
				Err(err) => warn!(hold = %hold.id.0, %order, "hold reaper: could not look the order up (will retry): {err}"),
			}
		}
		Ok(voided)
	}

	async fn reap_subscriptions(&self) -> Result<u32, MoneyLedgerError> {
		let mut voided = 0;
		for (hold, subscription) in self.active_holds(SUBSCRIPTION).await? {
			match self.subscriptions.state(SubscriptionId::from_raw(subscription)).await {
				Ok(Some(SubscriptionState::Failed)) => voided += u32::from(self.void(&hold, SUBSCRIPTION, subscription).await),
				Ok(_) => {}
				Err(err) => warn!(hold = %hold.id.0, %subscription, "hold reaper: could not look the subscription up (will retry): {err}"),
			}
		}
		Ok(voided)
	}

	/// The active holds placed for a `kind` of subject, each with the id its subject names.
	async fn active_holds(&self, kind: &str) -> Result<Vec<(Hold, Uuid)>, MoneyLedgerError> {
		let prefix = format!("{kind}:");
		let mut holds = self.money.list_holds(&prefix).await?;
		holds.retain(|hold| hold.state == HoldState::Active);
		Ok(holds
			.into_iter()
			.filter_map(|hold| {
				let id = hold.subject_ref.strip_prefix(&prefix).and_then(|raw| Uuid::parse_str(raw).ok());
				if id.is_none() {
					warn!(hold = %hold.id.0, subject = %hold.subject_ref, "hold reaper: a {kind} hold whose subject names no id — left alone");
				}
				id.map(|id| (hold, id))
			})
			.collect())
	}

	/// Whether the hold was voided.
	async fn void(&self, hold: &Hold, kind: &str, id: Uuid) -> bool {
		let request = match (MoneyKey::parse(&format!("reap:{}", hold.id.0)), SubjectRef::try_new(kind, id)) {
			(Ok(key), Ok(subject_ref)) => VoidRequest {
				scope: hold.scope.clone(),
				hold_id: hold.id.clone(),
				key,
				subject_ref,
			},
			(key, subject) => {
				warn!(hold = %hold.id.0, kind, %id, "hold reaper: could not name the void: {key:?} {subject:?}");
				return false;
			}
		};
		match self.money.void(&request).await {
			Ok(_) => {
				info!(hold = %hold.id.0, kind, %id, scope = %hold.scope, "hold reaper: voided a hold nothing will spend");
				true
			}
			Err(err) => {
				warn!(hold = %hold.id.0, kind, %id, "hold reaper: could not void (will retry): {err}");
				false
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use std::{
		collections::{HashMap, HashSet},
		sync::{Arc, Mutex},
	};

	use async_trait::async_trait;
	use invest_domain::{error::DomainError, money::Usdt};

	use super::*;
	use crate::{
		infrastructure::money::fake::InMemoryMoneyLedger,
		ports::money::{Hold, MoneyEventKind, MoneyEventSource, Refusal, ReserveRequest, ScopeId},
	};

	const AFTER: Duration = Duration::from_secs(900);
	const SUBJECT: &str = "itest-reaped";

	/// The book as far as the reaper sees it: the ids with a row. `lands_on_lookup` makes a
	/// row appear at the first lookup of an id — a placement that commits after the list.
	#[derive(Default)]
	struct Orders {
		rows: Mutex<HashSet<OrderId>>,
		lands_on_lookup: Mutex<HashSet<OrderId>>,
		down: Mutex<bool>,
	}

	#[async_trait]
	impl OrderPresence for Orders {
		async fn order_exists(&self, id: OrderId) -> Result<bool, DomainError> {
			if *self.down.lock().unwrap() {
				return Err(DomainError::Precondition("book unavailable".into()));
			}
			let mut rows = self.rows.lock().unwrap();
			if self.lands_on_lookup.lock().unwrap().remove(&id) {
				rows.insert(id);
			}
			Ok(rows.contains(&id))
		}
	}

	#[derive(Default)]
	struct Subscriptions(Mutex<HashMap<SubscriptionId, SubscriptionState>>);

	#[async_trait]
	impl SubscriptionStates for Subscriptions {
		async fn state(&self, id: SubscriptionId) -> Result<Option<SubscriptionState>, DomainError> {
			Ok(self.0.lock().unwrap().get(&id).copied())
		}
	}

	struct Rig {
		money: Arc<InMemoryMoneyLedger>,
		orders: Arc<Orders>,
		subscriptions: Arc<Subscriptions>,
		reaper: HoldReaper,
	}

	fn rig() -> Rig {
		let money = Arc::new(InMemoryMoneyLedger::new());
		money.fund(&ScopeId::invest(), SUBJECT, Usdt::parse_decimal("1000").unwrap());
		let orders = Arc::new(Orders::default());
		let subscriptions = Arc::new(Subscriptions::default());
		let reaper = HoldReaper::new(money.clone(), orders.clone(), subscriptions.clone(), AFTER);
		Rig {
			money,
			orders,
			subscriptions,
			reaper,
		}
	}

	/// A buy's hold, placed `age` seconds ago, for a fresh order id.
	async fn hold_aged(rig: &Rig, age: i64) -> (OrderId, Hold) {
		let order = OrderId::from_raw(Uuid::new_v4());
		let hold = rig
			.money
			.reserve(&ReserveRequest {
				scope: ScopeId::invest(),
				auth_subject: SUBJECT.into(),
				amount: Usdt::parse_decimal("10").unwrap(),
				ttl_seconds: None,
				key: MoneyKey::parse(&format!("book_order:{}:hold", order.raw().hyphenated())).unwrap(),
				subject_ref: SubjectRef::try_new("book_order", order.raw()).unwrap(),
			})
			.await
			.unwrap();
		rig.money.age_hold(&hold.id, age);
		(order, hold)
	}

	async fn state_of(rig: &Rig, hold: &Hold) -> HoldState {
		rig.money.hold(&hold.scope, &hold.id).await.unwrap().state
	}

	fn free_cash(rig: &Rig) -> Usdt {
		rig.money.compartment(&ScopeId::invest(), SUBJECT)
	}

	#[tokio::test]
	async fn an_orphan_older_than_the_age_is_voided_and_its_cash_comes_back() {
		let rig = rig();
		let (_, hold) = hold_aged(&rig, 901).await;
		assert_eq!(free_cash(&rig), Usdt::parse_decimal("990").unwrap());

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 1);

		assert_eq!(state_of(&rig, &hold).await, HoldState::Voided);
		assert_eq!(free_cash(&rig), Usdt::parse_decimal("1000").unwrap());
	}

	#[tokio::test]
	async fn an_orphan_younger_than_the_age_is_kept() {
		let rig = rig();
		let (_, hold) = hold_aged(&rig, 899).await;

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);

		assert_eq!(state_of(&rig, &hold).await, HoldState::Active);
	}

	#[tokio::test]
	async fn a_hold_with_an_order_row_is_kept_however_old() {
		let rig = rig();
		let (order, hold) = hold_aged(&rig, 100_000).await;
		rig.orders.rows.lock().unwrap().insert(order);

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);

		assert_eq!(state_of(&rig, &hold).await, HoldState::Active);
	}

	#[tokio::test]
	async fn an_order_that_lands_after_the_list_is_respected() {
		let rig = rig();
		let (order, hold) = hold_aged(&rig, 100_000).await;
		rig.orders.lands_on_lookup.lock().unwrap().insert(order);

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);

		assert_eq!(state_of(&rig, &hold).await, HoldState::Active);
	}

	/// A hold for a fresh `kind` of subject, just placed.
	async fn hold_for(rig: &Rig, kind: &str) -> (Uuid, Hold) {
		let id = Uuid::new_v4();
		let hold = rig
			.money
			.reserve(&ReserveRequest {
				scope: ScopeId::invest(),
				auth_subject: SUBJECT.into(),
				amount: Usdt::parse_decimal("10").unwrap(),
				ttl_seconds: None,
				key: MoneyKey::parse(&format!("{kind}:{id}:reserve")).unwrap(),
				subject_ref: SubjectRef::try_new(kind, id).unwrap(),
			})
			.await
			.unwrap();
		(id, hold)
	}

	#[tokio::test]
	async fn a_hold_of_another_subject_is_never_touched() {
		let rig = rig();
		let (_, hold) = hold_for(&rig, "book_trade").await;
		rig.money.age_hold(&hold.id, 100_000);

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);

		assert_eq!(state_of(&rig, &hold).await, HoldState::Active);
	}

	#[tokio::test]
	async fn the_hold_of_a_failed_subscription_is_voided_at_once_and_only_once() {
		let rig = rig();
		let (id, hold) = hold_for(&rig, SUBSCRIPTION).await;
		rig.subscriptions.0.lock().unwrap().insert(SubscriptionId::from_raw(id), SubscriptionState::Failed);

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 1);
		assert_eq!(state_of(&rig, &hold).await, HoldState::Voided);
		assert_eq!(free_cash(&rig), Usdt::parse_decimal("1000").unwrap());

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);
	}

	#[tokio::test]
	async fn the_hold_of_a_subscription_that_may_still_spend_it_is_kept_however_old() {
		let rig = rig();
		let mut holds = Vec::new();
		for state in [None, Some(SubscriptionState::Reserving), Some(SubscriptionState::Reserved), Some(SubscriptionState::Settled)] {
			let (id, hold) = hold_for(&rig, SUBSCRIPTION).await;
			rig.money.age_hold(&hold.id, 100_000);
			if let Some(state) = state {
				rig.subscriptions.0.lock().unwrap().insert(SubscriptionId::from_raw(id), state);
			}
			holds.push(hold);
		}

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);

		for hold in &holds {
			assert_eq!(state_of(&rig, hold).await, HoldState::Active);
		}
	}

	#[tokio::test]
	async fn an_unlisted_kind_does_not_keep_the_other_from_its_turn() {
		let rig = rig();
		let (id, hold) = hold_for(&rig, SUBSCRIPTION).await;
		rig.subscriptions.0.lock().unwrap().insert(SubscriptionId::from_raw(id), SubscriptionState::Failed);

		rig.money.outage("ListHolds", 1);
		assert!(rig.reaper.reap(now_unix()).await.is_err(), "the orders' list failed");

		assert_eq!(state_of(&rig, &hold).await, HoldState::Voided);
	}

	#[tokio::test]
	async fn a_failing_ledger_stops_neither_the_pass_nor_the_next_one() {
		let rig = rig();
		let (_, first) = hold_aged(&rig, 1_000).await;
		let (_, second) = hold_aged(&rig, 1_000).await;

		// The list down: the pass fails as a whole and touches nothing.
		rig.money.outage("ListHolds", 1);
		assert!(matches!(rig.reaper.reap(now_unix()).await, Err(MoneyLedgerError::Unavailable(_))));
		assert_eq!(state_of(&rig, &first).await, HoldState::Active);

		// The first Void refused: the other hold is still voided, and the first is retried
		// by the next pass.
		rig.money.outage("Void", 1);
		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 1);
		let states = [state_of(&rig, &first).await, state_of(&rig, &second).await];
		assert_eq!(states.iter().filter(|s| **s == HoldState::Voided).count(), 1, "{states:?}");

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 1);
		assert_eq!(state_of(&rig, &first).await, HoldState::Voided);
		assert_eq!(state_of(&rig, &second).await, HoldState::Voided);
	}

	#[tokio::test]
	async fn a_refused_void_or_an_unreadable_book_is_retried_not_fatal() {
		let rig = rig();
		let (_, hold) = hold_aged(&rig, 1_000).await;

		*rig.orders.down.lock().unwrap() = true;
		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);
		assert_eq!(state_of(&rig, &hold).await, HoldState::Active);
		*rig.orders.down.lock().unwrap() = false;

		rig.money.refuse("Void", Refusal::HoldNotActive);
		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);
		assert_eq!(state_of(&rig, &hold).await, HoldState::Active);
		rig.money.serve("Void");

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 1);
		assert_eq!(state_of(&rig, &hold).await, HoldState::Voided);
	}

	#[tokio::test]
	async fn a_repeat_pass_voids_nothing_twice() {
		let rig = rig();
		let (_, hold) = hold_aged(&rig, 1_000).await;

		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 1);
		assert_eq!(rig.reaper.reap(now_unix()).await.unwrap(), 0);

		let page = rig.money.pull(0, 100).await.unwrap();
		let voids = page.events.iter().filter(|event| event.kind == MoneyEventKind::HoldVoided && event.ref_id == hold.id.0).count();
		assert_eq!(voids, 1);
		assert_eq!(free_cash(&rig), Usdt::parse_decimal("1000").unwrap());
	}
}
