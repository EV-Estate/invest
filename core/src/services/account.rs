//! `account` context — the caller's invest account in banking and their mandate. Self-service
//! only: every RPC acts on the caller's own `sub`.

use invest_contracts::invest::v1::{self as pb, account_service_server::AccountService};
use invest_domain::{balance::ServiceId, request_key::RequestKey};
use tonic::{Request, Response, Status};

use crate::{
	AppState,
	application::account::{self as account_app, Account},
	ports::money::{MandateCaps, MandateOperation, UserBalance},
	services::support::{caller_id, map_err},
};

#[derive(Clone)]
pub struct AccountSvc {
	state: AppState,
}

impl AccountSvc {
	pub fn new(state: AppState) -> Self {
		Self { state }
	}
}

#[tonic::async_trait]
impl AccountService for AccountSvc {
	async fn get_my_account(&self, request: Request<pb::GetMyAccountRequest>) -> Result<Response<pb::MyAccount>, Status> {
		let user = caller_id(&request)?;
		let service = &request.get_ref().service;
		let service = (!service.is_empty()).then(|| ServiceId::parse(service)).transpose().map_err(map_err)?;
		let scope = account_app::scope_of(self.state.allocations.as_ref(), self.state.ledger.as_ref(), service.as_ref(), user)
			.await
			.map_err(map_err)?;
		let account = account_app::read(self.state.users.as_ref(), self.state.money.as_ref(), &scope, user).await.map_err(map_err)?;
		let no_access = matches!(account, Account::NoAccess);
		let balance = match account {
			Account::Open(balance) => Some(balance),
			Account::NoAccess | Account::MandateRequired => None,
		};
		Ok(Response::new(pb::MyAccount {
			mandate_ready: balance.as_ref().is_some_and(account_app::is_complete),
			balance: balance.map(balance_to_proto),
			// invest asks for a mandate in its own scope only.
			terms: self.state.mandate_caps.filter(|_| scope.is_invest()).map(terms_to_proto),
			account_scope: scope.as_str().to_owned(),
			no_access,
		}))
	}

	async fn request_mandate(&self, request: Request<pb::RequestMandateRequest>) -> Result<Response<pb::MandateRequest>, Status> {
		let user = caller_id(&request)?;
		// Required as on every mutation, but it does not name the request: the caller and the
		// caps do, so new keys make no new ones.
		RequestKey::parse(&request.get_ref().idempotency_key).map_err(map_err)?;
		let created = account_app::request_mandate(self.state.users.as_ref(), self.state.money.as_ref(), self.state.mandate_caps, user)
			.await
			.map_err(map_err)?;
		Ok(Response::new(pb::MandateRequest {
			request_id: created.id,
			grant_url: created.grant_url,
			expires_at: created.expires_at,
		}))
	}
}

fn operations(operations: &[MandateOperation]) -> Vec<String> {
	operations.iter().map(|operation| operation.as_str().to_owned()).collect()
}

fn balance_to_proto(balance: UserBalance) -> pb::my_account::Balance {
	let mandate = balance.mandate;
	pb::my_account::Balance {
		available: balance.available.to_decimal_string(),
		held: balance.held.to_decimal_string(),
		mandate: Some(pb::Mandate {
			operations: operations(&mandate.operations),
			id: mandate.id,
			cap_per_op: mandate.cap_per_op.to_decimal_string(),
			cap_24h: mandate.cap_24h.to_decimal_string(),
			cap_outstanding: mandate.cap_outstanding.to_decimal_string(),
			used_24h: mandate.used_24h.to_decimal_string(),
			outstanding: mandate.outstanding.to_decimal_string(),
			expires_at: mandate.expires_at.unwrap_or(0),
		}),
	}
}

fn terms_to_proto(caps: MandateCaps) -> pb::MandateTerms {
	pb::MandateTerms {
		operations: operations(&MandateOperation::REQUESTED),
		cap_per_op: caps.per_op().to_decimal_string(),
		cap_24h: caps.per_24h().to_decimal_string(),
		cap_outstanding: caps.outstanding().to_decimal_string(),
		cap_book_fill_24h: caps.book_fill_24h().to_decimal_string(),
	}
}
