//! Cross-cutting helpers shared by every service: the auth gates
//! (`caller_id`/`require_permission`), the domain→status error mapper, id parsers, and
//! the small wire-shape utilities. Each service module owns its own proto mappers.
//!
//! `Result<_, Status>` is tonic's mandated handler signature; `Status` is a large
//! type we don't control, so the large-err lint does not apply in this module.
#![allow(clippy::result_large_err)]

use std::time::{SystemTime, UNIX_EPOCH};

use evconcierge_auth::claims_of;
use invest_contracts::REFUSAL_CODE_METADATA;
use invest_domain::{
	authz::Permission,
	error::{DomainError, RefusalClass, RefusalCode},
	redemptions::RedemptionId,
	users::UserId,
};
use tonic::{Request, Status, metadata::MetadataValue};
use uuid::Uuid;

use crate::AppState;

/// The authenticated caller's concierge user id (the access-token `sub`). The auth layer
/// admits access tokens of the `invest` audience only, so `sub` is a person.
pub(super) fn caller_id<T>(request: &Request<T>) -> Result<UserId, Status> {
	let claims = claims_of(request).ok_or_else(|| Status::unauthenticated("missing claims"))?;
	if !claims.is_access() {
		return Err(Status::permission_denied("access token required"));
	}
	Uuid::parse_str(&claims.sub)
		.map(UserId::from_raw)
		.map_err(|_| Status::unauthenticated("subject is not a user id"))
}

/// Gate an RPC on an `invest:*` permission, read from the caller's projected seat (see
/// [`crate::ports::users`]). Every path fails closed: a caller concierge has not told
/// invest about, or whose permissions it has not stated, holds nothing; a suspended one
/// is refused outright; an unreadable projection is `UNAVAILABLE`.
pub(super) async fn require_permission<T>(state: &AppState, request: &Request<T>, permission: Permission) -> Result<(), Status> {
	if holds_permission(state, request, permission).await? {
		Ok(())
	} else {
		Err(Status::permission_denied(format!("requires {}", permission.as_str())))
	}
}

/// [`require_permission`] as a question rather than a gate: the same resolution and the
/// same fail-closed answers for a suspended account or an unreadable projection — only
/// the final "no" comes back as `Ok(false)` instead of `PERMISSION_DENIED`. For handlers
/// that serve everyone and merely *widen* for a permission holder.
///
/// The token's `token_version` is not compared here: the auth layer
/// ([`super::token_version`]) already refused a revoked token before any handler runs.
pub(super) async fn holds_permission<T>(state: &AppState, request: &Request<T>, permission: Permission) -> Result<bool, Status> {
	let caller = caller_id(request)?;
	let Some(standing) = state.users.standing(caller).await.map_err(|_| Status::unavailable("internal error"))? else {
		return Ok(false);
	};
	if !standing.active {
		return Err(Status::permission_denied("account is suspended"));
	}
	Ok(standing.may(permission))
}

/// The caller, when they may deal now: known to the projection and not suspended. Asked
/// before a money RPC writes anything — the relay would refuse a suspended holder's mint
/// anyway, but only after banking had held their cash for it.
pub(super) async fn active_caller<T>(state: &AppState, request: &Request<T>) -> Result<UserId, Status> {
	let caller = caller_id(request)?;
	match state.users.standing(caller).await.map_err(|_| Status::unavailable("internal error"))? {
		Some(standing) if standing.active => Ok(caller),
		Some(_) => Err(map_err(DomainError::refused(RefusalCode::AccountSuspended, "account is suspended"))),
		None => Err(map_err(DomainError::refused(
			RefusalCode::AccountPending,
			"your account is not known to invest yet — try again shortly",
		))),
	}
}

pub(super) fn parse_redemption_id(raw: &str) -> Result<RedemptionId, Status> {
	Uuid::parse_str(raw).map(RedemptionId::from_raw).map_err(|_| Status::invalid_argument("invalid redemption id"))
}

/// A user an operator's request names — a concierge user id. A malformed one is
/// `INVALID_ARGUMENT`: it is a field of the request, not the caller's own subject.
pub(super) fn parse_target_user(raw: &str) -> Result<UserId, Status> {
	Uuid::parse_str(raw).map(UserId::from_raw).map_err(|_| Status::invalid_argument("invalid user id"))
}

/// Treat an empty proto string field as an absent optional.
pub(super) fn optional(raw: &str) -> Option<&str> {
	if raw.is_empty() { None } else { Some(raw) }
}

/// The wall clock, for the staleness and history windows. A clock before the epoch is a
/// host misconfiguration; reading it as 0 makes every mark look fresh-or-future rather
/// than failing every request.
pub(super) fn unix_now() -> i64 {
	SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or_default()
}

/// Map a domain error to a gRPC status without leaking control-plane internals.
pub(super) fn map_err(err: DomainError) -> Status {
	match err {
		DomainError::NotFound { .. } => Status::not_found(err.to_string()),
		DomainError::Validation(_) => Status::invalid_argument(err.to_string()),
		DomainError::Forbidden(_) => Status::permission_denied(err.to_string()),
		DomainError::Precondition(_) => Status::failed_precondition(err.to_string()),
		DomainError::Conflict(_) => Status::already_exists(err.to_string()),
		DomainError::Refused { code, .. } => {
			let mut status = match code.class() {
				RefusalClass::Validation => Status::invalid_argument(err.to_string()),
				RefusalClass::Conflict => Status::already_exists(err.to_string()),
				RefusalClass::Forbidden => Status::permission_denied(err.to_string()),
				RefusalClass::Precondition => Status::failed_precondition(err.to_string()),
				RefusalClass::Unavailable => Status::unavailable(err.to_string()),
			};
			status.metadata_mut().insert(REFUSAL_CODE_METADATA, MetadataValue::from_static(code.as_str()));
			status
		}
		DomainError::Repository(detail) => {
			tracing::error!("repository failure behind a gRPC call: {detail}");
			Status::unavailable("internal error")
		}
	}
}

#[cfg(test)]
mod tests {
	use tonic::Code;

	use super::*;

	#[test]
	fn infrastructure_detail_never_reaches_the_caller() {
		let status = map_err(DomainError::Repository("connection refused to 10.42.0.1:5432".into()));
		assert_eq!(status.code(), Code::Unavailable);
		assert!(!status.message().contains("10.42"), "{}", status.message());
	}

	/// The code travels beside the status, spelled as the contract has it.
	#[test]
	fn a_refusal_carries_its_code_in_the_metadata() {
		for code in RefusalCode::ALL {
			let status = map_err(DomainError::refused(code, "why"));
			assert_eq!(status.metadata().get(REFUSAL_CODE_METADATA).and_then(|v| v.to_str().ok()), Some(code.as_str()));
			assert!(status.message().ends_with("why"), "{}", status.message());
		}
		assert_eq!(map_err(DomainError::refused(RefusalCode::IdempotencyConflict, "")).code(), Code::AlreadyExists);
		assert_eq!(map_err(DomainError::refused(RefusalCode::MoneyUnavailable, "")).code(), Code::Unavailable);
		assert!(map_err(DomainError::Conflict("x".into())).metadata().get(REFUSAL_CODE_METADATA).is_none());
	}

	#[test]
	fn an_operator_naming_a_malformed_user_is_told_so() {
		assert_eq!(parse_target_user("not-a-uuid").unwrap_err().code(), Code::InvalidArgument);
		assert!(parse_target_user("00000000-0000-0000-0000-000000000001").is_ok());
	}
}
