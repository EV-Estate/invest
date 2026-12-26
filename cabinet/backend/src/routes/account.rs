//! The caller's product accounts — `/cabinet/api/account*`: the balance a purchase may draw on,
//! the mandate that lets it, and the request for one.

use axum::{
	Json,
	body::Bytes,
	extract::{Query, State},
	http::HeaderMap,
};
use invest_domain::error::RefusalCode;
use serde::Deserialize;

use crate::{
	cookies::Cookies,
	dto,
	error::ApiError,
	routes::{authorize_mutation, funds::idempotency_key, parse_body, require_token},
	state::AppState,
};

/// `?service=` — the product about to be bought.
#[derive(Deserialize)]
pub struct AccountQuery {
	service: Option<String>,
}

/// `GET /api/account[?service=]` — the account a purchase of the product draws on, named by
/// `account_scope`, and the mandate there, live from banking; without a product, the invest
/// account. No mandate is an answer (`mandate_state: "required"`), not an error. Errors:
/// `account_pending`, `not_granted`, `money_unavailable`, `scope_frozen`, `scope_closed`,
/// `user_frozen`; for the product, `bad_request` (malformed) and `not_found`.
pub async fn get_account(State(st): State<AppState>, jar: Cookies, Query(q): Query<AccountQuery>) -> Result<Json<dto::Account>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let account = st
		.grpc
		.my_account(&token, q.service.unwrap_or_default())
		.await
		.map_err(|s| ApiError::read(s, "invest account unavailable"))?;
	Ok(Json(account.into()))
}

/// `POST /api/account/mandate` `{idempotency_key}` — ask banking for a mandate for the invest
/// account on `terms` and answer the page where the user grants it. Moves nothing. Until the
/// terms change every call answers the same page, whatever the key. Errors: those of
/// [`get_account`], `mandate_unavailable`, `invalid_idempotency_key`, `account_suspended`.
pub async fn request_mandate(State(st): State<AppState>, jar: Cookies, headers: HeaderMap, body: Bytes) -> Result<Json<dto::MandateRequest>, ApiError> {
	let session = authorize_mutation(&st, &jar, &headers).await?;
	let key = idempotency_key(&parse_body(&body))?;
	let created = st.grpc.request_mandate(&session.access_token, key).await?;
	// The page sends the browser there to confirm with a second factor, so a look-alike site is
	// the worst answer there is.
	if !st.config.is_wallet_page(&created.grant_url) {
		tracing::error!(grant_url = %created.grant_url, "the grant page of a mandate is not on CONCIERGE_PUBLIC_ORIGIN");
		return Err(ApiError::Refused {
			code: RefusalCode::MoneyUnavailable,
			message: "the page to grant the mandate is unavailable".into(),
		});
	}
	Ok(Json(created.into()))
}

#[cfg(test)]
mod tests {
	// `Status` is a large error type tonic mandates in handler signatures.
	#![allow(clippy::result_large_err)]

	use axum::http::StatusCode;
	use invest_contracts::{
		REFUSAL_CODE_METADATA,
		invest::v1::{
			self as iv,
			account_service_server::{AccountService, AccountServiceServer},
		},
	};
	use serde_json::{Value, json};
	use tonic::{Request as GrpcRequest, Response as GrpcResponse, Status, transport::Server};

	use crate::routes::test_support::{Harness, INVESTOR, bearer_ok, request, serve_core};

	const ACCOUNT: &str = "/cabinet/api/account";
	const MANDATE: &str = "/cabinet/api/account/mandate";
	const KEY: &str = "0f8b6c1e-5b0a-4c59-9d57-0c2f4b1f6f10";

	/// invest-core answering for one caller: their account as given, or a refusal's code.
	#[derive(Clone)]
	enum Core {
		Has(Box<iv::MyAccount>),
		Refuses(&'static str),
		/// Answers a request for a mandate with this page.
		Sends(&'static str),
	}
	impl Core {
		fn refused(&self) -> Result<iv::MyAccount, Status> {
			match self {
				Self::Has(account) => Ok(iv::MyAccount::clone(account)),
				Self::Sends(_) => Ok(iv::MyAccount::default()),
				Self::Refuses(code) => {
					let mut status = Status::failed_precondition("why");
					status.metadata_mut().insert(REFUSAL_CODE_METADATA, code.parse().unwrap());
					Err(status)
				}
			}
		}
	}

	#[tonic::async_trait]
	impl AccountService for Core {
		async fn get_my_account(&self, request: GrpcRequest<iv::GetMyAccountRequest>) -> Result<GrpcResponse<iv::MyAccount>, Status> {
			assert!(bearer_ok(&request));
			let mut account = self.refused()?;
			// As invest-core: a product of the scope `sa`, and every other of invest's.
			account.account_scope = if request.get_ref().service == "service_arb" { "sa".into() } else { "invest".into() };
			Ok(GrpcResponse::new(account))
		}

		async fn request_mandate(&self, request: GrpcRequest<iv::RequestMandateRequest>) -> Result<GrpcResponse<iv::MandateRequest>, Status> {
			assert!(bearer_ok(&request));
			self.refused()?;
			Ok(GrpcResponse::new(iv::MandateRequest {
				request_id: "r-1".into(),
				grant_url: match self {
					Self::Sends(page) => (*page).into(),
					_ => format!("https://concierge.test/wallet/mandate?request={}", request.get_ref().idempotency_key),
				},
				expires_at: 1_760_086_400,
			}))
		}
	}

	async fn harness(core: Core) -> Option<Harness> {
		Harness::new(Some(serve_core(Server::builder().add_service(AccountServiceServer::new(core))).await)).await
	}

	fn terms() -> iv::MandateTerms {
		iv::MandateTerms {
			operations: vec!["reserve".into(), "book_fill".into()],
			cap_per_op: "100".into(),
			cap_24h: "500".into(),
			cap_outstanding: "500".into(),
			cap_book_fill_24h: "300".into(),
		}
	}

	fn granted(mandate_ready: bool, expires_at: i64) -> iv::MyAccount {
		iv::MyAccount {
			mandate_ready,
			balance: Some(iv::my_account::Balance {
				available: "70".into(),
				held: "30".into(),
				mandate: Some(iv::Mandate {
					id: "m-1".into(),
					operations: vec!["reserve".into()],
					cap_per_op: "100".into(),
					cap_24h: "500".into(),
					cap_outstanding: "500".into(),
					used_24h: "30".into(),
					outstanding: "30".into(),
					expires_at,
				}),
			}),
			..Default::default()
		}
	}

	async fn read(core: Core) -> Option<(StatusCode, Value)> {
		let h = harness(core).await?;
		let signed = h.sign_in(INVESTOR).await;
		let (status, body, _) = h.send(request("GET", ACCOUNT, Some(&signed), None, false)).await;
		Some((status, body))
	}

	#[tokio::test]
	async fn an_account_without_a_mandate_says_what_to_ask_for() {
		let account = iv::MyAccount {
			terms: Some(terms()),
			..Default::default()
		};
		let Some(answer) = read(Core::Has(Box::new(account))).await else { return };
		let expected = json!({
			"account_scope": "invest",
			"mandate_state": "required",
			"balance": null,
			"mandate": null,
			"terms": {
				"operations": ["reserve", "book_fill"],
				"cap_per_op": "100", "cap_24h": "500", "cap_outstanding": "500", "cap_book_fill_24h": "300",
			},
		});
		assert_eq!(answer, (StatusCode::OK, expected));
	}

	#[tokio::test]
	async fn a_granted_account_carries_the_balance_and_the_use_of_the_mandate() {
		let Some((status, body)) = read(Core::Has(Box::new(granted(true, 0)))).await else { return };
		assert_eq!((status, &body["mandate_state"]), (StatusCode::OK, &json!("active")));
		assert_eq!(body["balance"], json!({"available": "70", "held": "30"}));
		assert_eq!((&body["mandate"]["used_24h"], &body["mandate"]["expires_at"]), (&json!("30"), &Value::Null));
		assert_eq!(body["terms"], Value::Null);

		let Some((_, body)) = read(Core::Has(Box::new(granted(false, 1_800_000_000)))).await else {
			return;
		};
		assert_eq!((&body["mandate_state"], &body["mandate"]["expires_at"]), (&json!("incomplete"), &json!("1800000000")));
	}

	#[tokio::test]
	async fn the_answer_names_the_account_of_the_product_and_does_not_invent_one() {
		let account = iv::MyAccount {
			no_access: true,
			..Default::default()
		};
		let Some(h) = harness(Core::Has(Box::new(account))).await else { return };
		let signed = h.sign_in(INVESTOR).await;
		let (status, body, _) = h.send(request("GET", "/cabinet/api/account?service=service_arb", Some(&signed), None, false)).await;
		let expected = json!({"account_scope": "sa", "mandate_state": "no_access", "balance": null, "mandate": null, "terms": null});
		assert_eq!((status, body), (StatusCode::OK, expected));
	}

	#[tokio::test]
	async fn a_grant_page_of_another_site_never_reaches_the_browser() {
		for page in ["https://evil.test/wallet/mandate?request=r-1", "https://concierge.test.evil.test/wallet"] {
			let Some(h) = harness(Core::Sends(page)).await else { return };
			let signed = h.sign_in(INVESTOR).await;
			let body = json!({ "idempotency_key": KEY }).to_string();
			let (status, answer, _) = h.send(request("POST", MANDATE, Some(&signed), Some(&body), true)).await;
			assert_eq!((status, &answer["code"]), (StatusCode::SERVICE_UNAVAILABLE, &json!("money_unavailable")));
			assert!(!answer.to_string().contains(page));
		}
	}

	#[tokio::test]
	async fn a_refusal_keeps_its_code_on_both_routes() {
		let Some(h) = harness(Core::Refuses("not_granted")).await else { return };
		let signed = h.sign_in(INVESTOR).await;
		let body = json!({ "idempotency_key": KEY }).to_string();
		for sent in [request("GET", ACCOUNT, Some(&signed), None, false), request("POST", MANDATE, Some(&signed), Some(&body), true)] {
			let (status, body, _) = h.send(sent).await;
			assert_eq!((status, &body["code"]), (StatusCode::PRECONDITION_FAILED, &json!("not_granted")));
		}
	}

	#[tokio::test]
	async fn a_mandate_is_asked_for_by_the_page_itself_and_with_a_key() {
		let Some(h) = harness(Core::Has(Box::default())).await else { return };
		let signed = h.sign_in(INVESTOR).await;
		let body = json!({ "idempotency_key": KEY }).to_string();
		let (status, answer, _) = h.send(request("POST", MANDATE, Some(&signed), Some(&body), true)).await;
		let expected = json!({
			"request_id": "r-1",
			"grant_url": format!("https://concierge.test/wallet/mandate?request={KEY}"),
			"expires_at": "1760086400",
		});
		assert_eq!((status, answer), (StatusCode::OK, expected));

		let (status, answer, _) = h.send(request("POST", MANDATE, Some(&signed), Some(&body), false)).await;
		assert_eq!((status, &answer["code"]), (StatusCode::FORBIDDEN, &json!("csrf")));
		let (status, answer, _) = h.send(request("POST", MANDATE, Some(&signed), Some("{}"), true)).await;
		assert_eq!((status, &answer["code"]), (StatusCode::BAD_REQUEST, &json!("invalid_idempotency_key")));
		let (status, _, _) = h.send(request("GET", ACCOUNT, None, None, false)).await;
		assert_eq!(status, StatusCode::UNAUTHORIZED);
	}
}
