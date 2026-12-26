use axum::{
	Json,
	body::Body,
	http::{HeaderValue, StatusCode, header},
	response::{IntoResponse, Response},
};
use evconcierge_client::ConciergeError;
use invest_contracts::REFUSAL_CODE_METADATA;
use invest_domain::error::{DomainError, RefusalClass, RefusalCode};
use serde_json::json;
use tonic::{Code, Status};

use crate::{analytics::Unavailable, session::SessionError};

/// Every `code` an error of this BFF may carry. The frontend's contract: add, never rename.
pub const CODES: [&str; 51] = [
	"access_required",
	"account_pending",
	"account_suspended",
	"bad_request",
	"below_minimum",
	"capacity_exceeded",
	"channels_unavailable",
	"conflict",
	"csrf",
	"exposure_unavailable",
	"failed_precondition",
	"forbidden",
	"idempotency_conflict",
	"insufficient_fund_cash",
	"insufficient_funds",
	"insufficient_units",
	"internal",
	"invalid_cursor",
	"invalid_idempotency_key",
	"mandate_cap",
	"mandate_required",
	"mandate_unavailable",
	"method_not_allowed",
	"money_refused",
	"money_unavailable",
	"not_a_member",
	"not_enough_owners",
	"not_found",
	"not_granted",
	"not_implemented",
	"not_redeemable",
	"notifications_unavailable",
	"payload_too_large",
	"product_closed",
	"rate_limited",
	"reauth_required",
	"required_topic",
	"scope_closed",
	"scope_frozen",
	"session_unavailable",
	"stale_nav",
	"timeout",
	"too_many_feeds",
	"unauthenticated",
	"unavailable",
	"unknown_channel",
	"unknown_topic",
	"upstream_failed",
	"user_frozen",
	"user_mismatch",
	"valuation_cooldown",
];

/// How invest-core starts the message of a refusal only a confirmed sign-in cures
/// (`fee_approvals::REAUTH_REQUIRED` in invest-core).
const REAUTH_REQUIRED: &str = "reauth_required:";
/// How concierge starts its answer to switching a required topic off.
const REQUIRED_TOPIC: &str = "required_topic:";
/// How concierge starts its answer to a channel the product does not have.
const UNKNOWN_CHANNEL: &str = "unknown_channel:";
/// How concierge answers any call for a scope that was closed.
const SCOPE_CLOSED: &str = "the scope is closed";
/// The BFF's HTTP error surface. Renders as `{ "error": <message>, "code": <code> }` with a
/// status mapped from the upstream gRPC code. `error` is prose and may change; `code` is the
/// contract, one of [`CODES`].
#[derive(Debug)]
pub enum ApiError {
	/// No valid session (401).
	Unauthenticated,
	/// CSRF double-submit or `Origin` check failed (403).
	Csrf,
	/// The page acts for another user than the session's (409): another tab changed the
	/// account. Nothing was sent.
	UserMismatch,
	/// Client input rejected before any upstream call (400).
	BadRequest(String),
	/// Client input refused here for a reason invest-core has a code for.
	Refused { code: RefusalCode, message: String },
	/// The caller holds as many of a bounded resource as one session may — book sockets (429).
	TooMany,
	/// The act needs the person to confirm their sign-in first (403 `reauth_required`): the
	/// cabinet starts `/cabinet/api/auth/reauth` and submits again.
	ReauthRequired,
	/// The session needs concierge and concierge cannot be reached (503). Nothing was
	/// closed: the next request may succeed.
	SessionUnavailable,
	/// Analytics cannot say what a fund holds (503): it is down, not configured, or answered
	/// against the contract. The cabinet hides the block.
	ExposureUnavailable,
	/// invest publishes no such topic (400).
	UnknownTopic,
	/// invest has no such notification channel (400).
	UnknownChannel,
	/// The topic is one invest must send, and neither it nor its mail can be switched off (412).
	RequiredTopic,
	/// concierge does not have the caller as an active member of invest's scope, so they have no
	/// notification settings here (412 `not_a_member`).
	NotAMember,
	/// concierge did not answer for the notification settings (503). A change whose answer was
	/// lost may have been taken, so the page reads the settings again.
	NotificationsUnavailable,
	/// invest's own channel switches do not exist yet (501).
	ChannelsUnavailable,
	/// A mutation failed upstream — surface invest-core's client-safe detail.
	Grpc(Status),
	/// A read failed upstream — map the code, but surface a fixed generic message
	/// (GET reads never leak upstream detail, e.g. "positions unavailable").
	ReadFailed { code: Code, refusal: Option<RefusalCode>, message: String },
	/// A failure on this side — the session store, randomness (500). The report is logged
	/// and sent to error monitoring; the browser gets a fixed string.
	Internal(color_eyre::Report),
}

impl ApiError {
	/// Build a read failure: map the gRPC code to HTTP but use the given generic message.
	pub fn read(status: Status, message: &str) -> Self {
		ApiError::ReadFailed {
			code: status.code(),
			refusal: refusal_of(&status),
			message: message.to_string(),
		}
	}
}

/// Give an error the router or an extractor answered in plain text, or with no body at all,
/// the shape of an [`ApiError`]. One that is JSON already is a handler's and stays.
pub async fn coded(response: Response) -> Response {
	let status = response.status();
	let is_json = response.headers().get(header::CONTENT_TYPE).is_some_and(|v| v.as_bytes().starts_with(b"application/json"));
	if !(status.is_client_error() || status.is_server_error()) || is_json {
		return response;
	}
	let (mut parts, _) = response.into_parts();
	parts.headers.remove(header::CONTENT_LENGTH);
	parts.headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
	let message = status.canonical_reason().unwrap_or("request failed").to_lowercase();
	Response::from_parts(parts, Body::from(json!({ "error": message, "code": code_for(status) }).to_string()))
}
/// The specific code invest-core gave a refusal. A word this build does not know is left out,
/// and the answer falls back to the code of its status.
fn refusal_of(status: &Status) -> Option<RefusalCode> {
	status.metadata().get(REFUSAL_CODE_METADATA)?.to_str().ok().and_then(|word| RefusalCode::parse(word).ok())
}

/// Codes invest-core uses for client-correctable conditions, whose `message()` is safe to
/// relay verbatim to the browser. Everything else (Internal/Unknown/Unavailable/DataLoss
/// and transport errors) is replaced with a generic string so internal detail never leaks.
fn client_safe(code: Code) -> bool {
	matches!(
		code,
		Code::InvalidArgument | Code::FailedPrecondition | Code::AlreadyExists | Code::NotFound | Code::PermissionDenied | Code::ResourceExhausted
	)
}

/// The code of an error known only by its status: an upstream refusal, or an answer of the
/// router's own (an unknown path, a deadline, a query that does not parse).
fn code_for(status: StatusCode) -> &'static str {
	match status {
		StatusCode::UNAUTHORIZED => "unauthenticated",
		StatusCode::FORBIDDEN => "forbidden",
		StatusCode::NOT_FOUND => "not_found",
		StatusCode::METHOD_NOT_ALLOWED => "method_not_allowed",
		StatusCode::CONFLICT => "conflict",
		StatusCode::PRECONDITION_FAILED => "failed_precondition",
		StatusCode::PAYLOAD_TOO_LARGE => "payload_too_large",
		StatusCode::TOO_MANY_REQUESTS => "rate_limited",
		StatusCode::NOT_IMPLEMENTED => "not_implemented",
		StatusCode::BAD_GATEWAY => "upstream_failed",
		StatusCode::SERVICE_UNAVAILABLE => "unavailable",
		StatusCode::GATEWAY_TIMEOUT => "timeout",
		status if status.is_client_error() => "bad_request",
		_ => "internal",
	}
}

/// gRPC status code → HTTP status (mirrors `httpStatusFor` in the old TS BFF).
fn http_status_for(code: Code) -> StatusCode {
	match code {
		Code::Unauthenticated => StatusCode::UNAUTHORIZED,
		Code::PermissionDenied => StatusCode::FORBIDDEN,
		Code::InvalidArgument => StatusCode::BAD_REQUEST,
		Code::NotFound => StatusCode::NOT_FOUND,
		Code::AlreadyExists => StatusCode::CONFLICT,
		Code::FailedPrecondition => StatusCode::PRECONDITION_FAILED,
		Code::ResourceExhausted => StatusCode::TOO_MANY_REQUESTS,
		// invest-core answers Unavailable on a repository or ledger failure — transient and
		// retryable, unlike a broken upstream protocol (502).
		Code::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
		Code::DeadlineExceeded => StatusCode::GATEWAY_TIMEOUT,
		Code::Unimplemented => StatusCode::NOT_IMPLEMENTED,
		// Unknown/Internal/DataLoss stay 502 — a genuine upstream protocol failure.
		_ => StatusCode::BAD_GATEWAY,
	}
}

impl From<SessionError> for ApiError {
	fn from(err: SessionError) -> Self {
		match err {
			SessionError::Missing | SessionError::Rejected => ApiError::Unauthenticated,
			SessionError::Unavailable => ApiError::SessionUnavailable,
			SessionError::Internal(report) => ApiError::Internal(report),
		}
	}
}

impl From<Unavailable> for ApiError {
	fn from(_: Unavailable) -> Self {
		ApiError::ExposureUnavailable
	}
}

/// For a call about the caller's notification settings; a call of a sign-in or a session is
/// `SessionError`'s.
impl From<ConciergeError> for ApiError {
	fn from(err: ConciergeError) -> Self {
		match err {
			ConciergeError::Rejected { message, .. } if message.starts_with(UNKNOWN_CHANNEL) => ApiError::UnknownChannel,
			ConciergeError::Rejected { code: Code::InvalidArgument, .. } => ApiError::UnknownTopic,
			ConciergeError::Rejected { message, .. } if message.starts_with(REQUIRED_TOPIC) => ApiError::RequiredTopic,
			ConciergeError::Rejected { message, .. } if message.starts_with(SCOPE_CLOSED) => ApiError::Refused {
				code: RefusalCode::ScopeClosed,
				message: "invest is closed".into(),
			},
			ConciergeError::Rejected { .. } => ApiError::NotAMember,
			// Not a sign-out: here a refusal is this service's credential, or a token concierge
			// took for the session a moment ago.
			err => {
				tracing::error!("concierge did not answer for a user's notification settings: {err}");
				ApiError::NotificationsUnavailable
			}
		}
	}
}

/// For input this BFF checks with invest's own domain types.
impl From<DomainError> for ApiError {
	fn from(err: DomainError) -> Self {
		match err {
			DomainError::Refused { code, message } => ApiError::Refused { code, message },
			other => ApiError::BadRequest(other.to_string()),
		}
	}
}

impl From<Status> for ApiError {
	fn from(s: Status) -> Self {
		if s.code() == Code::FailedPrecondition && s.message().starts_with(REAUTH_REQUIRED) {
			return ApiError::ReauthRequired;
		}
		ApiError::Grpc(s)
	}
}

impl IntoResponse for ApiError {
	fn into_response(self) -> Response {
		let (status, code, message) = match self {
			ApiError::Unauthenticated => (StatusCode::UNAUTHORIZED, "unauthenticated", "unauthenticated".to_string()),
			ApiError::Csrf => (StatusCode::FORBIDDEN, "csrf", "csrf".to_string()),
			ApiError::UserMismatch => (StatusCode::CONFLICT, "user_mismatch", "another account is signed in now; reload the page".to_string()),
			ApiError::BadRequest(m) => (StatusCode::BAD_REQUEST, "bad_request", m),
			ApiError::Refused { code, message } => {
				let status = match code.class() {
					RefusalClass::Validation => StatusCode::BAD_REQUEST,
					RefusalClass::Conflict => StatusCode::CONFLICT,
					RefusalClass::Forbidden => StatusCode::FORBIDDEN,
					RefusalClass::Precondition => StatusCode::PRECONDITION_FAILED,
					RefusalClass::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
				};
				(status, code.as_str(), message)
			}
			ApiError::TooMany => (StatusCode::TOO_MANY_REQUESTS, "too_many_feeds", "too many open book feeds".to_string()),
			ApiError::ReauthRequired => (StatusCode::FORBIDDEN, "reauth_required", "reauth_required".to_string()),
			ApiError::SessionUnavailable => (StatusCode::SERVICE_UNAVAILABLE, "session_unavailable", "sign-in is unavailable, try again".to_string()),
			ApiError::ExposureUnavailable => (StatusCode::SERVICE_UNAVAILABLE, "exposure_unavailable", "property exposure unavailable".to_string()),
			ApiError::UnknownChannel => (StatusCode::BAD_REQUEST, "unknown_channel", "invest has no such notification channel".to_string()),
			ApiError::UnknownTopic => (StatusCode::BAD_REQUEST, "unknown_topic", "invest has no such notification topic".to_string()),
			ApiError::RequiredTopic => (StatusCode::PRECONDITION_FAILED, "required_topic", "this notice cannot be switched off".to_string()),
			ApiError::NotAMember => (StatusCode::PRECONDITION_FAILED, "not_a_member", "this account has no notification settings in invest".to_string()),
			ApiError::NotificationsUnavailable => (StatusCode::SERVICE_UNAVAILABLE, "notifications_unavailable", "notification settings unavailable".to_string()),
			ApiError::ChannelsUnavailable => (StatusCode::NOT_IMPLEMENTED, "channels_unavailable", "invest has no channel switches of its own yet".to_string()),
			ApiError::Internal(report) => {
				tracing::error!(error = ?report, "internal error behind a cabinet request");
				(StatusCode::INTERNAL_SERVER_ERROR, "internal", "internal error".to_string())
			}
			ApiError::ReadFailed { code, refusal, message } => {
				let status = http_status_for(code);
				(status, refusal.map_or_else(|| code_for(status), RefusalCode::as_str), message)
			}
			ApiError::Grpc(s) => {
				// Only codes invest-core uses to express client-correctable conditions carry their
				// `message()` through to the browser; the rest (Internal/Unknown/Unavailable/
				// DataLoss/transport errors) could embed DB/path/dependency detail, so they get
				// a fixed generic string and the real detail is logged server-side. The gate is
				// on the gRPC code alone — a read and a mutation with the same code leak the same.
				let detail = if client_safe(s.code()) {
					if s.message().is_empty() { "request failed".to_string() } else { s.message().to_string() }
				} else {
					tracing::warn!(code = ?s.code(), message = %s.message(), "upstream error withheld from client");
					"request failed".to_string()
				};
				let status = http_status_for(s.code());
				(status, refusal_of(&s).map_or_else(|| code_for(status), RefusalCode::as_str), detail)
			}
		};
		(status, Json(json!({ "error": message, "code": code }))).into_response()
	}
}

#[cfg(test)]
mod tests {
	use axum::body::to_bytes;

	use super::*;

	async fn render(err: ApiError) -> (StatusCode, String) {
		let resp = err.into_response();
		let status = resp.status();
		let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
		let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
		(status, body["error"].as_str().unwrap().to_string())
	}

	/// The frontend acts on `code`, so each error's is pinned and every one is in the contract.
	#[tokio::test]
	async fn every_error_carries_its_code() {
		let grpc = |code| ApiError::Grpc(Status::new(code, "detail"));
		let cases = [
			(ApiError::Unauthenticated, 401, "unauthenticated"),
			(ApiError::Csrf, 403, "csrf"),
			(ApiError::UserMismatch, 409, "user_mismatch"),
			(ApiError::BadRequest("size is required".into()), 400, "bad_request"),
			(ApiError::TooMany, 429, "too_many_feeds"),
			(ApiError::ReauthRequired, 403, "reauth_required"),
			(ApiError::SessionUnavailable, 503, "session_unavailable"),
			(ApiError::from(Unavailable), 503, "exposure_unavailable"),
			(ApiError::UnknownTopic, 400, "unknown_topic"),
			(ApiError::UnknownChannel, 400, "unknown_channel"),
			(ApiError::RequiredTopic, 412, "required_topic"),
			(ApiError::NotAMember, 412, "not_a_member"),
			(ApiError::NotificationsUnavailable, 503, "notifications_unavailable"),
			(ApiError::ChannelsUnavailable, 501, "channels_unavailable"),
			(ApiError::Internal(color_eyre::eyre::eyre!("the store")), 500, "internal"),
			(ApiError::read(Status::not_found("x"), "book unavailable"), 404, "not_found"),
			(grpc(Code::Unauthenticated), 401, "unauthenticated"),
			(grpc(Code::PermissionDenied), 403, "forbidden"),
			(grpc(Code::InvalidArgument), 400, "bad_request"),
			(grpc(Code::AlreadyExists), 409, "conflict"),
			(grpc(Code::FailedPrecondition), 412, "failed_precondition"),
			(grpc(Code::ResourceExhausted), 429, "rate_limited"),
			(grpc(Code::Unavailable), 503, "unavailable"),
			(grpc(Code::DeadlineExceeded), 504, "timeout"),
			(grpc(Code::Unimplemented), 501, "not_implemented"),
			(grpc(Code::Internal), 502, "upstream_failed"),
		];
		for (err, status, code) in cases {
			let resp = err.into_response();
			assert_eq!(resp.status().as_u16(), status, "{code}");
			let body: serde_json::Value = serde_json::from_slice(&to_bytes(resp.into_body(), usize::MAX).await.unwrap()).unwrap();
			assert_eq!(body["code"], code);
			assert!(CODES.contains(&code), "{code} is part of the contract");
		}
	}

	/// invest-core's code reaches the browser on a mutation and on a read, and the status
	/// stays the one the gRPC code maps to.
	#[tokio::test]
	async fn every_refusal_of_invest_core_keeps_its_code() {
		let status = |word: &str| {
			let mut status = Status::failed_precondition("why");
			status.metadata_mut().insert(REFUSAL_CODE_METADATA, word.parse().unwrap());
			status
		};
		let answered = async |err: ApiError| {
			let resp = err.into_response();
			let http = resp.status();
			let body: serde_json::Value = serde_json::from_slice(&to_bytes(resp.into_body(), usize::MAX).await.unwrap()).unwrap();
			(http, body["code"].as_str().unwrap().to_owned())
		};
		for code in RefusalCode::ALL {
			assert!(CODES.contains(&code.as_str()), "{} is part of the contract", code.as_str());
			let expected = (StatusCode::PRECONDITION_FAILED, code.as_str().to_owned());
			assert_eq!(answered(ApiError::from(status(code.as_str()))).await, expected);
			assert_eq!(answered(ApiError::read(status(code.as_str()), "subscriptions unavailable")).await, expected);
		}
		assert_eq!(
			answered(ApiError::from(status("a_word_from_a_newer_core"))).await,
			(StatusCode::PRECONDITION_FAILED, "failed_precondition".to_owned()),
			"an unknown word is not passed on"
		);
	}

	#[tokio::test]
	async fn internal_status_is_replaced_with_generic_message() {
		let leak = "sqlx: connection refused at postgres://hub:hunter2@10.0.0.5/bank";
		let (status, message) = render(ApiError::Grpc(Status::internal(leak))).await;
		assert_eq!(status, StatusCode::BAD_GATEWAY);
		assert_eq!(message, "request failed");
		assert!(!message.contains("postgres"));
	}

	#[tokio::test]
	async fn client_safe_status_message_passes_through() {
		let (status, message) = render(ApiError::Grpc(Status::invalid_argument("insufficient available balance"))).await;
		assert_eq!(status, StatusCode::BAD_REQUEST);
		assert_eq!(message, "insufficient available balance");
	}

	/// The one word the cabinet acts on, whatever invest-core said after it.
	#[tokio::test]
	async fn a_refusal_only_a_fresh_sign_in_cures_is_reauth_required() {
		let (status, message) = render(ApiError::from(Status::failed_precondition("reauth_required: confirm your sign-in"))).await;
		assert_eq!((status, message.as_str()), (StatusCode::FORBIDDEN, "reauth_required"));
		let (status, message) = render(ApiError::from(Status::failed_precondition("precondition failed: a fund with no holders"))).await;
		assert_eq!((status, message.as_str()), (StatusCode::PRECONDITION_FAILED, "precondition failed: a fund with no holders"));
	}

	#[tokio::test]
	async fn unavailable_transport_error_is_withheld() {
		let (status, message) = render(ApiError::Grpc(Status::unavailable("tcp connect error: 127.0.0.1:50051"))).await;
		assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
		assert_eq!(message, "request failed");
	}

	#[test]
	fn grpc_codes_map_to_their_http_status() {
		let cases = [
			(Code::Unauthenticated, StatusCode::UNAUTHORIZED),
			(Code::PermissionDenied, StatusCode::FORBIDDEN),
			(Code::InvalidArgument, StatusCode::BAD_REQUEST),
			(Code::NotFound, StatusCode::NOT_FOUND),
			(Code::AlreadyExists, StatusCode::CONFLICT),
			(Code::FailedPrecondition, StatusCode::PRECONDITION_FAILED),
			(Code::ResourceExhausted, StatusCode::TOO_MANY_REQUESTS),
			(Code::Unavailable, StatusCode::SERVICE_UNAVAILABLE),
			(Code::DeadlineExceeded, StatusCode::GATEWAY_TIMEOUT),
			(Code::Unimplemented, StatusCode::NOT_IMPLEMENTED),
			(Code::Unknown, StatusCode::BAD_GATEWAY),
			(Code::Internal, StatusCode::BAD_GATEWAY),
			(Code::DataLoss, StatusCode::BAD_GATEWAY),
		];
		for (code, expected) in cases {
			assert_eq!(http_status_for(code), expected, "{code:?}");
		}
	}
}
