//! The Invest section of the caller's notification settings — `/cabinet/api/notifications/*`:
//! invest's own topics and channel switches, held by concierge.
//!
//! Every change answers the settings after it, so the page never guesses what a refusal or a
//! race left behind.

use axum::{Json, body::Bytes, extract::State, http::HeaderMap};
use evconcierge_client::proto::NotificationSettings;
use uuid::Uuid;

use crate::{
	cookies::Cookies,
	dto,
	error::ApiError,
	routes::{authorize_mutation, parse_body, require_session, required, required_bool},
	state::AppState,
};

/// `GET /api/notifications/settings`. Errors: `not_a_member`, `scope_closed`,
/// `notifications_unavailable`, `session_unavailable`.
pub async fn get_settings(State(st): State<AppState>, jar: Cookies) -> Result<Json<dto::NotificationSettings>, ApiError> {
	let session = require_session(&st, &jar).await?;
	// concierge answers this read for the user's id under invest's own credential and sees no
	// token, so whether the session was revoked has to be asked first.
	st.sessions.me(&session, false).await?;
	let channels = async { st.channels.read(session.user_id).await.map_err(ApiError::from) };
	let (settings, channels) = tokio::try_join!(settings_of(&st, session.user_id), channels)?;
	Ok(Json(dto::NotificationSettings::new(settings, channels)))
}

/// `POST /api/notifications/topics` `{topic, subscribed, email_enabled}` — follow or leave one
/// topic, and say whether it may mail. All three are required. Errors: `unknown_topic`,
/// `required_topic`, `not_a_member`, `scope_closed`, `notifications_unavailable`.
pub async fn set_topic(State(st): State<AppState>, jar: Cookies, headers: HeaderMap, body: Bytes) -> Result<Json<dto::NotificationSettings>, ApiError> {
	let session = authorize_mutation(&st, &jar, &headers).await?;
	let body = parse_body(&body);
	let topic = required(&body, "topic").ok_or_else(|| ApiError::BadRequest("topic is required".into()))?;
	let (subscribed, email_enabled) = (required_bool(&body, "subscribed")?, required_bool(&body, "email_enabled")?);
	// Read first: were it read after the change and failed, the page would hear that nothing
	// was changed.
	let channels = st.channels.read(session.user_id).await?;
	let settings = st.inbox.set_topic(&session.access_token, &topic, subscribed, email_enabled).await?;
	Ok(Json(dto::NotificationSettings::new(settings, channels)))
}

/// `POST /api/notifications/channels` `{channel, enabled}` — switch one of invest's own channels.
/// Both are required. Errors: `channels_unavailable` while concierge has none per product,
/// `unknown_channel`, `not_a_member`, `scope_closed`, `notifications_unavailable`.
pub async fn set_channel(State(st): State<AppState>, jar: Cookies, headers: HeaderMap, body: Bytes) -> Result<Json<dto::NotificationSettings>, ApiError> {
	let session = authorize_mutation(&st, &jar, &headers).await?;
	let body = parse_body(&body);
	let channel = required(&body, "channel").ok_or_else(|| ApiError::BadRequest("channel is required".into()))?;
	let enabled = required_bool(&body, "enabled")?;
	let settings = settings_of(&st, session.user_id).await?;
	let channels = st.channels.set(&session.access_token, &channel, enabled).await?.ok_or(ApiError::ChannelsUnavailable)?;
	Ok(Json(dto::NotificationSettings::new(settings, Some(channels))))
}

/// The settings of a member. For anyone else concierge answers the empty message, so as not to
/// say whose id it was given; a member's always carries their address.
async fn settings_of(st: &AppState, user: Uuid) -> Result<NotificationSettings, ApiError> {
	let settings = st.inbox.settings(user).await?;
	if settings == NotificationSettings::default() {
		return Err(ApiError::NotAMember);
	}
	Ok(settings)
}

#[cfg(test)]
mod tests {
	use std::sync::{Arc, Mutex};

	use async_trait::async_trait;
	use axum::http::StatusCode;
	use evconcierge_client::ConciergeError;
	use serde_json::{Value, json};
	use tonic::Code;
	use uuid::Uuid;

	use crate::{
		notifications::{ProductChannel, ProductChannels},
		routes::{
			router,
			test_support::{Harness, INVESTOR, Signed, Standing, request},
		},
	};

	const SETTINGS: &str = "/cabinet/api/notifications/settings";
	const TOPICS: &str = "/cabinet/api/notifications/topics";
	const CHANNELS: &str = "/cabinet/api/notifications/channels";

	/// concierge once it has switches per product.
	struct Switches(Mutex<Vec<ProductChannel>>);

	#[async_trait]
	impl ProductChannels for Switches {
		async fn read(&self, _: Uuid) -> Result<Option<Vec<ProductChannel>>, ConciergeError> {
			Ok(Some(self.0.lock().unwrap().clone()))
		}

		async fn set(&self, _: &str, channel: &str, enabled: bool) -> Result<Option<Vec<ProductChannel>>, ConciergeError> {
			let mut channels = self.0.lock().unwrap();
			let found = channels.iter_mut().find(|c| c.channel == channel).ok_or_else(|| ConciergeError::Rejected {
				code: Code::InvalidArgument,
				message: format!("unknown_channel: {channel}"),
			})?;
			found.enabled = enabled;
			Ok(Some(channels.clone()))
		}
	}

	async fn signed() -> Option<(Harness, Signed)> {
		let h = Harness::new(None).await?;
		let signed = h.sign_in(INVESTOR).await;
		Some((h, signed))
	}

	async fn post(h: &Harness, signed: &Signed, uri: &str, body: Value) -> (StatusCode, Value) {
		let (status, body, _) = h.send(request("POST", uri, Some(signed), Some(&body.to_string()), true)).await;
		(status, body)
	}

	#[tokio::test]
	async fn the_settings_are_invest_s_topics_beside_the_account_s_switches() {
		let Some((h, signed)) = signed().await else { return };
		let (status, body, _) = h.send(request("GET", SETTINGS, Some(&signed), None, false)).await;
		assert_eq!(status, StatusCode::OK);
		assert_eq!(body["channels"], Value::Null, "concierge has none per product yet");
		assert_eq!(
			body["account"],
			json!({"in_app_enabled": true, "email_enabled": false, "email": "investor@example.test", "email_verified": true})
		);
		assert_eq!(
			body["topics"][1],
			json!({
				"topic": "invest:fee-terms", "label": "Fee terms", "description": "", "subscribed": true, "email_enabled": true,
				"required": true, "required_reason": "the notice period",
			})
		);
		assert_eq!(body["topics"][0]["required_reason"], Value::Null);
	}

	#[tokio::test]
	async fn a_revoked_session_reads_no_settings() {
		let Some((h, signed)) = signed().await else { return };
		h.concierge.refuse_me();
		let (status, body, _) = h.send(request("GET", SETTINGS, Some(&signed), None, false)).await;
		assert_eq!((status, &body["code"]), (StatusCode::UNAUTHORIZED, &json!("unauthenticated")));
		assert_eq!(body["account"], Value::Null);
	}

	#[tokio::test]
	async fn no_settings_are_shown_to_a_non_member_or_in_a_closed_scope() {
		let topic = json!({"topic": "invest:fund:quy-nhon", "subscribed": true, "email_enabled": false});
		let channel = json!({"channel": "email", "enabled": false});
		for (standing, code) in [(Standing::Stranger, "not_a_member"), (Standing::ScopeClosed, "scope_closed")] {
			let Some((h, signed)) = signed().await else { return };
			h.concierge.stand(standing);
			let (status, body, _) = h.send(request("GET", SETTINGS, Some(&signed), None, false)).await;
			assert_eq!((status, &body["code"]), (StatusCode::PRECONDITION_FAILED, &json!(code)));
			for (uri, change) in [(TOPICS, &topic), (CHANNELS, &channel)] {
				let (status, body) = post(&h, &signed, uri, change.clone()).await;
				assert_eq!((status, &body["code"]), (StatusCode::PRECONDITION_FAILED, &json!(code)), "{uri}");
			}
		}
	}

	#[tokio::test]
	async fn a_topic_is_switched_and_the_answer_is_the_settings_after_it() {
		let Some((h, signed)) = signed().await else { return };
		let change = json!({"topic": "invest:fund:quy-nhon", "subscribed": true, "email_enabled": false});
		let (status, body) = post(&h, &signed, TOPICS, change).await;
		assert_eq!(status, StatusCode::OK);
		assert_eq!((&body["topics"][0]["subscribed"], &body["topics"][0]["email_enabled"]), (&json!(true), &json!(false)));
	}

	#[tokio::test]
	async fn what_cannot_be_switched_says_why() {
		let Some((h, signed)) = signed().await else { return };
		let change = |topic: &str| json!({"topic": topic, "subscribed": false, "email_enabled": false});
		for (body, status, code) in [
			(change("invest:fee-terms"), StatusCode::PRECONDITION_FAILED, "required_topic"),
			(change("sa:reports"), StatusCode::BAD_REQUEST, "unknown_topic"),
			(json!({"topic": "invest:fund:quy-nhon", "subscribed": false}), StatusCode::BAD_REQUEST, "bad_request"),
			(json!({"subscribed": true, "email_enabled": true}), StatusCode::BAD_REQUEST, "bad_request"),
		] {
			let (got, answer) = post(&h, &signed, TOPICS, body).await;
			assert_eq!((got, &answer["code"]), (status, &json!(code)));
		}
		h.concierge.lose_inbox();
		let (status, answer) = post(&h, &signed, TOPICS, change("invest:fund:quy-nhon")).await;
		assert_eq!((status, &answer["code"]), (StatusCode::SERVICE_UNAVAILABLE, &json!("notifications_unavailable")));
		let (status, _, _) = h.send(request("POST", TOPICS, Some(&signed), Some("{}"), false)).await;
		assert_eq!(status, StatusCode::FORBIDDEN, "not from the cabinet's own page");
	}

	#[tokio::test]
	async fn the_channel_switches_wait_for_concierge_and_then_work() {
		let Some((mut h, signed)) = signed().await else { return };
		let change = json!({"channel": "email", "enabled": false});
		let (status, answer) = post(&h, &signed, CHANNELS, change.clone()).await;
		assert_eq!((status, &answer["code"]), (StatusCode::NOT_IMPLEMENTED, &json!("channels_unavailable")));

		h.state.channels = Arc::new(Switches(Mutex::new(vec![ProductChannel {
			channel: "email".into(),
			label: "Email".into(),
			description: String::new(),
			enabled: true,
			account_enabled: true,
		}])));
		h.app = router(h.state.clone());
		let (status, answer) = post(&h, &signed, CHANNELS, change).await;
		let switched = json!([{"channel": "email", "label": "Email", "description": "", "enabled": false, "account_enabled": true}]);
		assert_eq!((status, &answer["channels"]), (StatusCode::OK, &switched));
		let (_, body, _) = h.send(request("GET", SETTINGS, Some(&signed), None, false)).await;
		assert_eq!(body["channels"], switched);
		for (body, code) in [
			(json!({"channel": "pager", "enabled": true}), "unknown_channel"),
			(json!({"channel": "email", "enabled": "no"}), "bad_request"),
			(json!({"enabled": true}), "bad_request"),
		] {
			let (status, answer) = post(&h, &signed, CHANNELS, body).await;
			assert_eq!((status, &answer["code"]), (StatusCode::BAD_REQUEST, &json!(code)));
		}
	}
}
