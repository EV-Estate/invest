//! The signed-in user's notification settings for invest, as two ports.
//!
//! [`ScopeInbox`] is concierge's `ScopeInboxService`: invest's own topics, and nothing of
//! another product. The adapter is concierge's `evconcierge_client`; tests use a fake.
//!
//! [`ProductChannels`] is the switches of the channels (in-app, email and what the product
//! declares) for invest alone. Its shape is concierge's `ScopeChannelService`, which the client
//! this crate uses does not carry yet: today a scope client reads the account's switches, over
//! every product, and sets none. [`NoProductChannels`] stands here until then; an
//! `impl ProductChannels for ConciergeClient` over `scope_channels` and `set_scope_channel`
//! replaces it, and no route changes.

use async_trait::async_trait;
use evconcierge_client::{ConciergeClient, ConciergeError, proto::NotificationSettings};
use uuid::Uuid;

#[async_trait]
pub trait ScopeInbox: Send + Sync {
	/// invest's topics as they stand for the user, with the account's own switches. A user
	/// who is not a member of invest's scope has no topics.
	async fn settings(&self, user: Uuid) -> Result<NotificationSettings, ConciergeError>;

	/// Follow or leave a topic, and say whether it may mail. concierge takes the user from
	/// their token. Answers the settings after it.
	async fn set_topic(&self, access_token: &str, topic: &str, subscribed: bool, email_enabled: bool) -> Result<NotificationSettings, ConciergeError>;
}

#[async_trait]
impl ScopeInbox for ConciergeClient {
	async fn settings(&self, user: Uuid) -> Result<NotificationSettings, ConciergeError> {
		self.scope_notification_settings(user).await
	}

	async fn set_topic(&self, access_token: &str, topic: &str, subscribed: bool, email_enabled: bool) -> Result<NotificationSettings, ConciergeError> {
		self.set_scope_topic_subscription(access_token, topic, subscribed, email_enabled).await
	}
}

/// One channel of invest's and the user's switch for it, apart from every other product's.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProductChannel {
	/// `in_app`, `email`, or one the product declares.
	pub channel: String,
	pub label: String,
	pub description: String,
	pub enabled: bool,
	/// False while the account's switch of the channel is off, which wins.
	pub account_enabled: bool,
}

#[async_trait]
pub trait ProductChannels: Send + Sync {
	/// Every channel of invest's. `None` while concierge has no switches per product; empty for
	/// a user who is not a member of invest's scope.
	async fn read(&self, user: Uuid) -> Result<Option<Vec<ProductChannel>>, ConciergeError>;

	/// Switch one channel and answer them all. `None` while the switches do not exist, and
	/// nothing was set. A channel invest does not have is `Rejected` with INVALID_ARGUMENT and
	/// a message that starts `unknown_channel:`.
	async fn set(&self, access_token: &str, channel: &str, enabled: bool) -> Result<Option<Vec<ProductChannel>>, ConciergeError>;
}

/// concierge before it has switches per product.
pub struct NoProductChannels;

#[async_trait]
impl ProductChannels for NoProductChannels {
	async fn read(&self, _: Uuid) -> Result<Option<Vec<ProductChannel>>, ConciergeError> {
		Ok(None)
	}

	async fn set(&self, _: &str, _: &str, _: bool) -> Result<Option<Vec<ProductChannel>>, ConciergeError> {
		Ok(None)
	}
}
