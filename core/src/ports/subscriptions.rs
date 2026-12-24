//! Persistence + read port for the [`Subscription`] aggregate — the record of the
//! subscription saga (`invest_domain::subscriptions`).
//!
//! The use case writes the record (`Reserving`) BEFORE it asks banking for the hold, so a
//! hold banking placed is always traceable to a row; then stamps the outcome — the hold's
//! id and the `Reserved` event (whose outbox row the relay turns into the mint and the
//! capture), or the refusal. Each method is atomic. The relay writes the terminal states
//! itself, after the ledgers moved.

use async_trait::async_trait;
use invest_domain::{
	architecture::Repository,
	error::DomainError,
	request_key::RequestKey,
	subscriptions::{Subscription, SubscriptionId, SubscriptionState},
	users::UserId,
};

use crate::ports::{
	money::{HoldId, ScopeId},
	page::{Page, PageRequest},
};

#[async_trait]
pub trait SubscriptionRepository: Repository<Aggregate = Subscription> {
	/// Persist a brand-new subscription, `Reserving`, in `scope` — the scope its hold will
	/// be placed in and captured from. The user's `key` is taken in the same write, so of two
	/// requests racing under one key exactly one opens and the other gets its record.
	async fn open(&self, subscription: &Subscription, scope: &ScopeId, key: Option<RequestKey>) -> Result<Opened<SubscriptionRecord>, DomainError>;

	/// banking holds the cash: apply [`Subscription::reserved`], record `hold`, and drain
	/// the `Reserved` event into the outbox — in one transaction. A no-op on one that is past
	/// `Reserving`: two retries of one request may both bring the answer.
	async fn reserved(&self, subscription: &mut Subscription, hold: &HoldId) -> Result<(), DomainError>;

	/// banking refused the hold (or could not be asked): apply [`Subscription::refuse`]
	/// and record why. A no-op on one that is past `Reserving`.
	async fn refused(&self, subscription: &mut Subscription, reason: &str) -> Result<(), DomainError>;

	/// Load a subscription by id (no lock; for queries).
	async fn find_by_id(&self, id: SubscriptionId) -> Result<Option<SubscriptionRecord>, DomainError>;

	/// The subscription `user` opened under `key`.
	async fn find_by_key(&self, user: UserId, key: RequestKey) -> Result<Option<SubscriptionRecord>, DomainError>;

	/// A user's subscriptions, newest first.
	async fn list_by_user(&self, user: UserId, page: &PageRequest) -> Result<Page<SubscriptionRecord>, DomainError>;
}

/// Where a subscription stands — the one question the hold reaper asks of this store, so it
/// can be tested without a whole [`SubscriptionRepository`].
#[async_trait]
pub trait SubscriptionStates: Send + Sync {
	/// `None` for an id no subscription has.
	async fn state(&self, id: SubscriptionId) -> Result<Option<SubscriptionState>, DomainError>;
}

#[async_trait]
impl<T: SubscriptionRepository> SubscriptionStates for T {
	async fn state(&self, id: SubscriptionId) -> Result<Option<SubscriptionState>, DomainError> {
		Ok(self.find_by_id(id).await?.map(|record| record.subscription.state()))
	}
}

/// What opening a record under a request key did.
#[derive(Debug)]
pub enum Opened<T> {
	New,
	/// The key already names this record; nothing was written.
	Existing(T),
}

/// A subscription as the store holds it: the aggregate plus what the saga recorded about
/// it.
#[derive(Clone, Debug)]
pub struct SubscriptionRecord {
	pub subscription: Subscription,
	pub scope: ScopeId,
	pub hold_id: Option<HoldId>,
	/// Why it failed — banking's refusal reason, or the relay's rollback reason.
	pub failure_reason: Option<String>,
	/// Unix seconds.
	pub created_at: i64,
}
