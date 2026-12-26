//! The user's invest account: their compartment in the scope `invest`, the only money invest
//! spends for them, and the mandate that lets it.
//!
//! The account is banking's. The user puts money on it from `main` on evinvest.ltd, and grants
//! the mandate there with a second factor; invest reads both and can only ask for the mandate.
//! It never asks for `SPILL`, so a short account is `insufficient_funds` and `main` is never
//! touched.

use invest_domain::{
	error::{DomainError, RefusalCode},
	request_key::RequestKey,
	users::UserId,
};

use crate::{
	application::funds::{require_active, require_auth_subject},
	ports::{
		UserDirectory,
		money::{MandateCaps, MandateOperation, MandateRequest, MoneyKey, MoneyLedger, MoneyLedgerError, NewMandateRequest, Refusal, ScopeId, UserBalance},
	},
};

/// The caller's invest account. `None` when they gave invest no live mandate: banking then
/// tells nothing of the account, and the mandate is what to ask them for. A state, not a
/// refusal, because every new user starts there.
pub async fn read(users: &dyn UserDirectory, money: &dyn MoneyLedger, user: UserId) -> Result<Option<UserBalance>, DomainError> {
	let auth_subject = require_auth_subject(users, user).await?;
	match money.user_balance(&ScopeId::invest(), &auth_subject).await {
		Ok(balance) => Ok(Some(balance)),
		Err(MoneyLedgerError::Refused(Refusal::MandateRequired)) => Ok(None),
		Err(err) => Err(answer(err)),
	}
}

/// Whether the mandate allows everything invest's flows need. One granted for less (an older
/// request) has to be asked for again.
pub fn is_complete(balance: &UserBalance) -> bool {
	MandateOperation::REQUESTED.iter().all(|needed| balance.mandate.operations.contains(needed))
}

/// Ask for the caller's mandate with `caps`, the configured ones. `key` names one intent, so a
/// retry gets the same page to open.
pub async fn request_mandate(users: &dyn UserDirectory, money: &dyn MoneyLedger, caps: Option<MandateCaps>, user: UserId, key: RequestKey) -> Result<MandateRequest, DomainError> {
	require_active(users, user).await?;
	let caps = caps.ok_or_else(|| DomainError::refused(RefusalCode::MandateUnavailable, "invest cannot ask for a mandate yet"))?;
	let request = NewMandateRequest {
		scope: ScopeId::invest(),
		caps,
		// banking's keys are per client, not per user, and its answer names no user: without the
		// user in the key, two people's equal keys would share one request.
		key: MoneyKey::parse(&format!("mandate:{}:{}", user.raw().hyphenated(), key.raw().hyphenated()))?,
	};
	money.request_mandate(&request).await.map_err(|err| match err {
		// The caps are checked at boot, so the terms banking calls invalid are the client's:
		// invest has no grant on users' compartments in the scope, or the scope is unknown.
		MoneyLedgerError::Invalid(_) | MoneyLedgerError::NotFound => {
			tracing::error!("banking does not let invest ask for a mandate — check the `compartments` grant of client `invest` in scope `invest`: {err}");
			DomainError::refused(RefusalCode::NotGranted, "invest may not ask for a mandate")
		}
		MoneyLedgerError::IdempotencyConflict(_) => DomainError::refused(RefusalCode::IdempotencyConflict, "this key already asked for a mandate on other terms — use a new one"),
		err => answer(err),
	})
}

/// Any other answer of banking's, by its code.
fn answer(err: MoneyLedgerError) -> DomainError {
	if let MoneyLedgerError::Refused(refusal) = &err {
		if matches!(refusal, Refusal::NotGranted) {
			tracing::error!("banking does not let invest read a user's account — check the `compartments` grant of client `invest` in scope `invest`");
		}
		return err.into();
	}
	tracing::error!("the money ledger did not answer for a user's account: {err}");
	DomainError::refused(RefusalCode::MoneyUnavailable, "the money ledger is unavailable, try again")
}

#[cfg(test)]
mod tests {
	use async_trait::async_trait;
	use invest_domain::money::Usdt;

	use super::*;
	use crate::{
		infrastructure::money::fake::InMemoryMoneyLedger,
		ports::{UserStanding, money::UserMandate},
	};

	const SUBJECT: &str = "subject-1";

	/// One user, whose standing is `active`.
	struct Known {
		active: bool,
	}

	#[async_trait]
	impl UserDirectory for Known {
		async fn standing(&self, _: UserId) -> Result<Option<UserStanding>, DomainError> {
			Ok(Some(UserStanding {
				active: self.active,
				permissions: None,
			}))
		}

		async fn token_version(&self, _: UserId) -> Result<Option<u64>, DomainError> {
			Ok(None)
		}

		async fn auth_subject(&self, _: UserId) -> Result<Option<String>, DomainError> {
			Ok(Some(SUBJECT.into()))
		}
	}

	const ACTIVE: Known = Known { active: true };

	fn usdt(raw: &str) -> Usdt {
		Usdt::parse_decimal(raw).unwrap()
	}

	fn caps(per_op: &str) -> Option<MandateCaps> {
		Some(MandateCaps::try_new(usdt(per_op), usdt("1000"), usdt("1000"), usdt("1000")).unwrap())
	}

	fn mandate(operations: &[MandateOperation]) -> UserMandate {
		UserMandate {
			id: "m-1".into(),
			operations: operations.to_vec(),
			cap_per_op: usdt("100"),
			cap_24h: usdt("1000"),
			cap_outstanding: usdt("1000"),
			used_24h: Usdt::ZERO,
			outstanding: Usdt::ZERO,
			expires_at: None,
		}
	}

	fn key() -> RequestKey {
		RequestKey::parse(&uuid::Uuid::new_v4().to_string()).unwrap()
	}

	fn code<T: std::fmt::Debug>(result: Result<T, DomainError>) -> RefusalCode {
		match result {
			Err(DomainError::Refused { code, .. }) => code,
			other => panic!("expected a refusal, got {other:?}"),
		}
	}

	#[tokio::test]
	async fn an_account_without_a_mandate_is_a_state_and_one_with_it_is_the_invest_balance() {
		let money = InMemoryMoneyLedger::new();
		money.fund(&ScopeId::invest(), SUBJECT, usdt("40"));
		money.fund(&ScopeId::parse("sa").unwrap(), SUBJECT, usdt("7"));
		assert_eq!(read(&ACTIVE, &money, UserId::new()).await.unwrap(), None);

		money.grant_mandate(&ScopeId::invest(), SUBJECT, mandate(&MandateOperation::REQUESTED));
		let balance = read(&ACTIVE, &money, UserId::new()).await.unwrap().unwrap();
		assert_eq!(balance.available, usdt("40"), "another product's account is not counted");
		assert!(is_complete(&balance));
	}

	#[tokio::test]
	async fn a_mandate_for_less_than_invest_needs_is_not_complete() {
		let money = InMemoryMoneyLedger::new();
		money.grant_mandate(&ScopeId::invest(), SUBJECT, mandate(&[MandateOperation::Reserve]));
		assert!(!is_complete(&read(&ACTIVE, &money, UserId::new()).await.unwrap().unwrap()));
	}

	#[tokio::test]
	async fn a_repeat_opens_the_same_page_and_another_user_s_equal_key_another() {
		let (money, user, key) = (InMemoryMoneyLedger::new(), UserId::new(), key());
		let first = request_mandate(&ACTIVE, &money, caps("100"), user, key).await.unwrap();
		assert_eq!(request_mandate(&ACTIVE, &money, caps("100"), user, key).await.unwrap(), first);
		assert_ne!(request_mandate(&ACTIVE, &money, caps("100"), UserId::new(), key).await.unwrap().id, first.id);
		assert_eq!(
			code(request_mandate(&ACTIVE, &money, caps("200"), user, key).await),
			RefusalCode::IdempotencyConflict,
			"the caps changed in between"
		);
	}

	#[tokio::test]
	async fn what_stands_in_the_way_has_its_code() {
		let money = InMemoryMoneyLedger::new();
		let user = UserId::new();
		assert_eq!(code(request_mandate(&ACTIVE, &money, None, user, key()).await), RefusalCode::MandateUnavailable);
		assert_eq!(
			code(request_mandate(&Known { active: false }, &money, caps("100"), user, key()).await),
			RefusalCode::AccountSuspended
		);
		money.refuse("GetUserBalance", Refusal::NotGranted);
		assert_eq!(code(read(&ACTIVE, &money, user).await), RefusalCode::NotGranted);
		money.serve("GetUserBalance");
		money.outage("GetUserBalance", 1);
		assert_eq!(code(read(&ACTIVE, &money, user).await), RefusalCode::MoneyUnavailable);
		money.refuse("CreateMandateRequest", Refusal::ScopeClosed);
		assert_eq!(code(request_mandate(&ACTIVE, &money, caps("100"), user, key()).await), RefusalCode::ScopeClosed);
	}
}
