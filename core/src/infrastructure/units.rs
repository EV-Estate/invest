//! What a holder may still spend of a product, decided inside a transaction — the gate a
//! redemption and a sell share, since both spend the same units.

use invest_domain::{
	balance::{LedgerAccountKey, ServiceId},
	error::DomainError,
	money::Shares,
	users::UserId,
};
use sqlx::PgConnection;

use super::outbox;
use crate::ports::ledger::Ledger;

/// Serialize on `user`'s units of `service` until the transaction ends. Every request that
/// spends units takes this before it reads [`free_units`]; the book takes its own lock first.
pub(super) async fn lock_units(conn: &mut PgConnection, user: UserId, service: &ServiceId) -> Result<(), DomainError> {
	sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('units:' || $1 || ':' || $2, 0))")
		.bind(user.raw().to_string())
		.bind(service.as_str())
		.execute(&mut *conn)
		.await
		.map_err(|err| DomainError::Repository(format!("units lock of {user} in '{service}': {err}")))?;
	Ok(())
}

/// The ledger's free units minus those that undrained events already claim. Read under
/// [`lock_units`], so a request committed while this one waited is counted.
///
/// The claims come first: the relay takes no lock here, and a claim it applies between the
/// two reads is then counted twice, which refuses for a moment, instead of not at all, which
/// spends the units twice.
pub(super) async fn free_units(conn: &mut PgConnection, ledger: &dyn Ledger, user: UserId, service: &ServiceId) -> Result<Shares, DomainError> {
	let claimed = outbox::units_in_flight(conn, user.raw(), service.as_str()).await?;
	let available = ledger.balance(&LedgerAccountKey::UserShares(service.clone(), user)).await?.available();
	Ok(Shares::from_base_units(available.saturating_sub(claimed)))
}
