//! The user's product accounts: their compartment in a product's scope, the only money invest
//! spends on that product, and the mandate that lets it. Most products are of the scope
//! `invest`, and its account is the invest account.
//!
//! The account is banking's. The user puts money on it from `main` on evinvest.ltd, and grants
//! the mandate there with a second factor; invest reads both and can only ask for the mandate.
//! It never asks for `SPILL`, so a short account is `insufficient_funds` and `main` is never
//! touched.

use invest_domain::{
	balance::ServiceId,
	error::{DomainError, RefusalCode},
	users::UserId,
};
use uuid::Uuid;

use crate::{
	application::funds::{allocation_for_holder, require_active, require_auth_subject},
	ports::{
		AllocationRegistry, Ledger, UserDirectory,
		money::{MandateCaps, MandateOperation, MandateRequest, MoneyKey, MoneyLedger, MoneyLedgerError, NewMandateRequest, Refusal, ScopeId, UserBalance},
	},
};

/// What invest can know of a user's account in one scope.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Account {
	/// banking gives invest no access to users' accounts in a scope other than its own, so
	/// neither the balance nor the mandate can be told. Not a zero and not a missing mandate.
	NoAccess,
	/// The user gave invest no live mandate: banking then tells nothing of the account. A
	/// state, not a refusal, because every new user starts there.
	MandateRequired,
	Open(UserBalance),
}

/// The scope whose account a purchase of `service` draws on; without a product, invest's own.
/// `NotFound` for a product the user may not see, as everywhere in the catalog.
pub async fn scope_of(allocations: &dyn AllocationRegistry, ledger: &dyn Ledger, service: Option<&ServiceId>, user: UserId) -> Result<ScopeId, DomainError> {
	let Some(service) = service else { return Ok(ScopeId::invest()) };
	allocation_for_holder(allocations, ledger, service, user, false).await?;
	allocations.scope(service).await
}

/// The caller's account in `scope`, as banking has it now.
pub async fn read(users: &dyn UserDirectory, money: &dyn MoneyLedger, scope: &ScopeId, user: UserId) -> Result<Account, DomainError> {
	let auth_subject = require_auth_subject(users, user).await?;
	match money.user_balance(scope, &auth_subject).await {
		Ok(balance) => Ok(Account::Open(balance)),
		Err(MoneyLedgerError::Refused(Refusal::MandateRequired)) => Ok(Account::MandateRequired),
		// In its own scope invest must have the grant, so there it stays an operator's to cure.
		Err(MoneyLedgerError::Refused(Refusal::NotGranted)) if !scope.is_invest() => Ok(Account::NoAccess),
		Err(err) => Err(answer(err)),
	}
}

/// Whether the mandate allows everything invest's flows need. One granted for less (an older
/// request) has to be asked for again.
pub fn is_complete(balance: &UserBalance) -> bool {
	MandateOperation::REQUESTED.iter().all(|needed| balance.mandate.operations.contains(needed))
}

/// Ask for the caller's mandate with `caps`, the configured ones, in invest's own scope. The
/// same caps answer the same request for good: banking extends one that expired.
pub async fn request_mandate(users: &dyn UserDirectory, money: &dyn MoneyLedger, caps: Option<MandateCaps>, user: UserId) -> Result<MandateRequest, DomainError> {
	require_active(users, user).await?;
	let caps = caps.ok_or_else(|| DomainError::refused(RefusalCode::MandateUnavailable, "invest cannot ask for a mandate yet"))?;
	let request = NewMandateRequest {
		scope: ScopeId::invest(),
		caps,
		key: mandate_key(user, caps)?,
	};
	money.request_mandate(&request).await.map_err(|err| match err {
		// The caps are checked at boot, so the terms banking calls invalid are the client's:
		// invest has no grant on users' compartments in the scope, or the scope is unknown.
		MoneyLedgerError::Invalid(_) | MoneyLedgerError::NotFound => {
			tracing::warn!("banking does not let invest ask for a mandate — check the `compartments` grant of client `invest` in scope `invest`: {err}");
			DomainError::refused(RefusalCode::NotGranted, "invest may not ask for a mandate")
		}
		err => answer(err),
	})
}

/// banking's key for the one request of this user on these terms. banking keeps every request
/// for good, so a key the caller chose would let them grow its table without limit. The user is
/// in it because banking's keys are per client and its answer names no user; the terms are,
/// because banking refuses other terms under a key it knows.
fn mandate_key(user: UserId, caps: MandateCaps) -> Result<MoneyKey, DomainError> {
	let operations = MandateOperation::REQUESTED.map(MandateOperation::as_str).join(",");
	let caps = [caps.per_op(), caps.per_24h(), caps.outstanding(), caps.book_fill_24h()]
		.map(|cap| cap.to_decimal_string())
		.join("|");
	let terms = Uuid::new_v5(&user.raw(), format!("{operations}|{caps}").as_bytes());
	MoneyKey::parse(&format!("mandate:{}:{}", user.raw().hyphenated(), terms.hyphenated()))
}

/// Any other answer of banking's, by its code. A warning, not an error: each is one user's
/// page view, and a banking that is down would otherwise flood the error monitoring.
fn answer(err: MoneyLedgerError) -> DomainError {
	if let MoneyLedgerError::Refused(refusal) = &err {
		if matches!(refusal, Refusal::NotGranted) {
			tracing::warn!("banking does not let invest read a user's account — check the `compartments` grant of client `invest` in scope `invest`");
		}
		return err.into();
	}
	tracing::warn!("the money ledger did not answer for a user's account: {err}");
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

	fn sa() -> ScopeId {
		ScopeId::parse("sa").unwrap()
	}

	fn code<T: std::fmt::Debug>(result: Result<T, DomainError>) -> RefusalCode {
		match result {
			Err(DomainError::Refused { code, .. }) => code,
			other => panic!("expected a refusal, got {other:?}"),
		}
	}

	#[tokio::test]
	async fn an_account_without_a_mandate_is_a_state_and_one_with_it_is_the_scope_s_balance() {
		let (money, invest) = (InMemoryMoneyLedger::new(), ScopeId::invest());
		money.fund(&invest, SUBJECT, usdt("40"));
		money.fund(&sa(), SUBJECT, usdt("7"));
		assert_eq!(read(&ACTIVE, &money, &invest, UserId::new()).await.unwrap(), Account::MandateRequired);

		money.grant_mandate(&invest, SUBJECT, mandate(&MandateOperation::REQUESTED));
		let Account::Open(balance) = read(&ACTIVE, &money, &invest, UserId::new()).await.unwrap() else {
			panic!("the mandate was granted");
		};
		assert_eq!(balance.available, usdt("40"), "another scope's account is not counted");
		assert!(is_complete(&balance));
		assert_eq!(read(&ACTIVE, &money, &sa(), UserId::new()).await.unwrap(), Account::MandateRequired, "a mandate is for one scope");
	}

	/// What invest has no right to read is said to be unknown in another product's scope, and is
	/// a broken deployment in its own.
	#[tokio::test]
	async fn a_scope_invest_has_no_grant_in_is_its_own_state() {
		let money = InMemoryMoneyLedger::new();
		money.refuse("GetUserBalance", Refusal::NotGranted);
		assert_eq!(read(&ACTIVE, &money, &sa(), UserId::new()).await.unwrap(), Account::NoAccess);
		assert_eq!(code(read(&ACTIVE, &money, &ScopeId::invest(), UserId::new()).await), RefusalCode::NotGranted);
	}

	#[test]
	fn a_mandate_for_less_than_invest_needs_is_not_complete() {
		let balance = |operations: &[MandateOperation]| UserBalance {
			available: Usdt::ZERO,
			held: Usdt::ZERO,
			mandate: mandate(operations),
		};
		assert!(!is_complete(&balance(&[MandateOperation::Reserve])));
		assert!(is_complete(&balance(&MandateOperation::REQUESTED)));
	}

	#[tokio::test]
	async fn a_user_has_one_request_per_set_of_caps() {
		let (money, user) = (InMemoryMoneyLedger::new(), UserId::new());
		let ask = async |user: UserId, per_op: &str| request_mandate(&ACTIVE, &money, caps(per_op), user).await.unwrap();
		let first = ask(user, "100").await;
		assert_eq!(ask(user, "100").await, first);
		assert_ne!(ask(UserId::new(), "100").await.id, first.id, "another user's is another");
		let changed = ask(user, "200").await;
		assert_ne!(changed.id, first.id, "changed caps are a new request, not a conflict");
		assert_eq!(ask(user, "200").await, changed);
	}

	#[tokio::test]
	async fn what_stands_in_the_way_has_its_code() {
		let money = InMemoryMoneyLedger::new();
		let user = UserId::new();
		assert_eq!(code(request_mandate(&ACTIVE, &money, None, user).await), RefusalCode::MandateUnavailable);
		assert_eq!(code(request_mandate(&Known { active: false }, &money, caps("100"), user).await), RefusalCode::AccountSuspended);
		money.refuse("GetUserBalance", Refusal::NotGranted);
		assert_eq!(code(read(&ACTIVE, &money, &ScopeId::invest(), user).await), RefusalCode::NotGranted);
		money.serve("GetUserBalance");
		money.outage("GetUserBalance", 1);
		assert_eq!(code(read(&ACTIVE, &money, &ScopeId::invest(), user).await), RefusalCode::MoneyUnavailable);
		money.refuse("CreateMandateRequest", Refusal::ScopeClosed);
		assert_eq!(code(request_mandate(&ACTIVE, &money, caps("100"), user).await), RefusalCode::ScopeClosed);
	}
}
