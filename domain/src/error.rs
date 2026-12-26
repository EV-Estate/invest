use thiserror::Error;

#[derive(Debug, Error)]
pub enum DomainError {
	#[error("{entity} not found: {id}")]
	NotFound { entity: &'static str, id: String },
	#[error("conflict: {0}")]
	Conflict(String),
	#[error("validation failed: {0}")]
	Validation(String),
	/// A domain policy forbids the action for this caller in principle (e.g. only the
	/// staking user may revoke, and only while the fund owns the allocation): retrying
	/// later changes nothing. Distinct from `Validation` (bad input) and from
	/// `Precondition` (a caller who IS entitled, refused by the current state) — it maps
	/// to gRPC `permission_denied`, not `invalid_argument` or `failed_precondition`.
	#[error("forbidden: {0}")]
	Forbidden(String),
	/// The request is well-formed and the caller is entitled to make it, but the system or
	/// the aggregate is not in a state that admits it *right now* — the outflow pause, a
	/// frozen account, an investor subscribing to a product they may only view. Only the
	/// state stands in the way, and the same request goes through once it changes. Distinct
	/// from `Validation` (the input is wrong) and `Forbidden` (the caller may never): it
	/// maps to gRPC `failed_precondition`, so a client can tell "fix your request" from
	/// "ask an operator" from "this is not for you".
	#[error("precondition failed: {0}")]
	Precondition(String),
	/// A refusal a client must tell apart from every other of its class: the class decides
	/// the status exactly as the variants above do, and `code` travels beside it, so nobody
	/// parses `message`.
	#[error("{}: {message}", .code.class().prefix())]
	Refused { code: RefusalCode, message: String },
	/// Unexpected failure from a driven adapter (e.g. the database). Carries a
	/// description for logging only — it is never surfaced verbatim to clients,
	/// and an infrastructure failure must never be mapped to `Validation`.
	#[error("repository error: {0}")]
	Repository(String),
}

impl DomainError {
	pub fn refused(code: RefusalCode, message: impl Into<String>) -> Self {
		Self::Refused { code, message: message.into() }
	}
}

/// Why a request was refused, as a client acts on it. The words are the contract of
/// the wire (invest-core's `x-invest-error-code`, the cabinet BFF's `code`): add, never rename.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RefusalCode {
	/// The request key is missing where it is required, or is not a UUID.
	InvalidIdempotencyKey,
	/// The key already names a request on other terms.
	IdempotencyConflict,
	/// A page cursor that names no row of the list it was given to.
	InvalidCursor,
	/// The product is a draft, or closed to this kind of dealing.
	ProductClosed,
	/// The caller may view the product, not invest in it.
	AccessRequired,
	/// The mint would exceed the product's unit cap.
	CapacityExceeded,
	/// Too little to buy one unit step, or units worth nothing.
	BelowMinimum,
	/// No price to deal at: the mark is too old, or a request resumed after it moved.
	StaleNav,
	/// More units than are free in the holding.
	InsufficientUnits,
	/// A reserved allocation's own cash does not cover the redemption.
	InsufficientFundCash,
	/// The units are held in kind and leave through the book only.
	NotRedeemable,
	/// The caller posted a valuation the redemption would be priced at.
	ValuationCooldown,
	/// banking: the compartment does not cover the hold.
	InsufficientFunds,
	/// banking: no live mandate for invest, or one that does not allow the operation.
	MandateRequired,
	/// banking: the mandate stands, but the amount is above one of its caps.
	MandateCap,
	/// banking: the user is frozen.
	UserFrozen,
	/// banking: the scope is frozen.
	ScopeFrozen,
	/// invest cannot ask for a mandate: its caps are not configured in this deployment.
	MandateUnavailable,
	/// banking: the scope is closed and takes no new money.
	ScopeClosed,
	/// banking: invest itself is not granted this in the scope. Nothing the person does cures it.
	NotGranted,
	/// banking refused for a reason a client has no answer to.
	MoneyRefused,
	/// banking did not answer: a read has nothing to show, and a request that needed a hold is
	/// closed and moved nothing.
	MoneyUnavailable,
	/// The account has not reached invest's projection yet.
	AccountPending,
	/// The account is suspended.
	AccountSuspended,
	/// Too few owners are left to decide a change once the one who asks is set aside.
	NotEnoughOwners,
}
impl RefusalCode {
	pub const ALL: [Self; 25] = [
		Self::InvalidIdempotencyKey,
		Self::IdempotencyConflict,
		Self::InvalidCursor,
		Self::ProductClosed,
		Self::AccessRequired,
		Self::CapacityExceeded,
		Self::BelowMinimum,
		Self::StaleNav,
		Self::InsufficientUnits,
		Self::InsufficientFundCash,
		Self::NotRedeemable,
		Self::ValuationCooldown,
		Self::InsufficientFunds,
		Self::MandateRequired,
		Self::MandateCap,
		Self::MandateUnavailable,
		Self::UserFrozen,
		Self::ScopeFrozen,
		Self::ScopeClosed,
		Self::NotGranted,
		Self::MoneyRefused,
		Self::MoneyUnavailable,
		Self::AccountPending,
		Self::AccountSuspended,
		Self::NotEnoughOwners,
	];

	/// What kind of answer the refusal is — the same split as [`DomainError`]'s variants.
	pub fn class(self) -> RefusalClass {
		match self {
			Self::InvalidIdempotencyKey
			| Self::InvalidCursor
			| Self::ProductClosed
			| Self::CapacityExceeded
			| Self::BelowMinimum
			| Self::StaleNav
			| Self::InsufficientUnits
			| Self::InsufficientFundCash => RefusalClass::Validation,
			Self::IdempotencyConflict => RefusalClass::Conflict,
			Self::AccountSuspended => RefusalClass::Forbidden,
			Self::AccessRequired
			| Self::NotRedeemable
			| Self::ValuationCooldown
			| Self::InsufficientFunds
			| Self::MandateRequired
			| Self::MandateCap
			| Self::UserFrozen
			| Self::ScopeFrozen
			| Self::ScopeClosed
			| Self::NotGranted
			| Self::MandateUnavailable
			| Self::MoneyRefused
			| Self::AccountPending
			| Self::NotEnoughOwners => RefusalClass::Precondition,
			Self::MoneyUnavailable => RefusalClass::Unavailable,
		}
	}
}

wire_vocabulary!(RefusalCode, "refusal code", {
	InvalidIdempotencyKey => "invalid_idempotency_key",
	IdempotencyConflict => "idempotency_conflict",
	InvalidCursor => "invalid_cursor",
	ProductClosed => "product_closed",
	AccessRequired => "access_required",
	CapacityExceeded => "capacity_exceeded",
	BelowMinimum => "below_minimum",
	StaleNav => "stale_nav",
	InsufficientUnits => "insufficient_units",
	InsufficientFundCash => "insufficient_fund_cash",
	NotRedeemable => "not_redeemable",
	ValuationCooldown => "valuation_cooldown",
	InsufficientFunds => "insufficient_funds",
	MandateRequired => "mandate_required",
	MandateCap => "mandate_cap",
	MandateUnavailable => "mandate_unavailable",
	UserFrozen => "user_frozen",
	ScopeFrozen => "scope_frozen",
	ScopeClosed => "scope_closed",
	NotGranted => "not_granted",
	MoneyRefused => "money_refused",
	MoneyUnavailable => "money_unavailable",
	AccountPending => "account_pending",
	AccountSuspended => "account_suspended",
	NotEnoughOwners => "not_enough_owners",
});

/// The class of a [`RefusalCode`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RefusalClass {
	Validation,
	Conflict,
	Forbidden,
	Precondition,
	Unavailable,
}

impl RefusalClass {
	fn prefix(self) -> &'static str {
		match self {
			Self::Validation => "validation failed",
			Self::Conflict => "conflict",
			Self::Forbidden => "forbidden",
			Self::Precondition => "precondition failed",
			Self::Unavailable => "unavailable",
		}
	}
}

#[cfg(test)]
mod tests {
	use std::collections::BTreeSet;

	use super::*;

	/// The words are on the wire and in the cabinet's contract; each reads back as itself.
	#[test]
	fn every_refusal_code_round_trips_and_no_two_share_a_word() {
		let words: BTreeSet<_> = RefusalCode::ALL.iter().map(|code| code.as_str()).collect();
		assert_eq!(words.len(), RefusalCode::ALL.len());
		for code in RefusalCode::ALL {
			assert_eq!(RefusalCode::parse(code.as_str()).unwrap(), code);
		}
		assert!(RefusalCode::parse("something_else").is_err());
	}

	#[test]
	fn a_refusal_reads_like_the_variant_of_its_class() {
		assert_eq!(
			DomainError::refused(RefusalCode::StaleNav, "old mark").to_string(),
			DomainError::Validation("old mark".into()).to_string()
		);
		assert_eq!(
			DomainError::refused(RefusalCode::InsufficientFunds, "x").to_string(),
			DomainError::Precondition("x".into()).to_string()
		);
	}
}
