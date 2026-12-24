//! The client's name for one money request, so a retry is told from a second request.

use uuid::Uuid;

use crate::error::{DomainError, RefusalCode};

/// How long a key is on the wire: the hyphenated form of a UUID and no other.
pub const REQUEST_KEY_LEN: usize = 36;

/// The key a client makes for one Subscribe or Redeem and sends again with every retry of
/// it. Unique per user and operation, and remembered as long as the record it created —
/// for good.
///
/// A UUID in one spelling only: a looser rule would let one key arrive as two.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RequestKey(Uuid);

impl RequestKey {
	pub fn parse(raw: &str) -> Result<Self, DomainError> {
		// The length rules out the braced, URN and unhyphenated forms `Uuid` also reads.
		let key = (raw.len() == REQUEST_KEY_LEN).then(|| Uuid::parse_str(raw).ok()).flatten().filter(|key| !key.is_nil());
		key.map(Self)
			.ok_or_else(|| DomainError::refused(RefusalCode::InvalidIdempotencyKey, "idempotency key must be a UUID in its 36-character form"))
	}

	pub fn raw(self) -> Uuid {
		self.0
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_key_is_a_hyphenated_uuid_whatever_its_case() {
		let lower = RequestKey::parse("0f8b6c1e-5b0a-4c59-9d57-0c2f4b1f6f10").unwrap();
		assert_eq!(RequestKey::parse("0F8B6C1E-5B0A-4C59-9D57-0C2F4B1F6F10").unwrap(), lower);
	}

	#[test]
	fn a_malformed_key_is_refused_with_its_code() {
		for bad in [
			"",
			"retry-1",
			"0f8b6c1e5b0a4c599d570c2f4b1f6f10",
			"{0f8b6c1e-5b0a-4c59-9d57-0c2f4b1f6f10}",
			"urn:uuid:0f8b6c1e-5b0a-4c59-9d57-0c2f4b1f6f10",
			" 0f8b6c1e-5b0a-4c59-9d57-0c2f4b1f6f1",
			"0f8b6c1e-5b0a-4c59-9d57-0c2f4b1f6f1g",
			"00000000-0000-0000-0000-000000000000",
		] {
			let err = RequestKey::parse(bad).unwrap_err();
			assert!(
				matches!(
					err,
					DomainError::Refused {
						code: RefusalCode::InvalidIdempotencyKey,
						..
					}
				),
				"{bad:?}: {err:?}"
			);
		}
	}
}
