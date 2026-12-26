//! The investor's own routes: the catalog, prices, positions, subscriptions and
//! redemptions — behind `/cabinet/api/allocations*` and `/cabinet/api/funds/*`.

use axum::{
	Json,
	body::Bytes,
	extract::{Query, State},
	http::HeaderMap,
};
use invest_contracts::invest::v1 as iv;
use invest_domain::{
	balance::ServiceId,
	error::{DomainError, RefusalCode},
	money::Usdt,
	request_key::RequestKey,
};
use serde::Deserialize;
use serde_json::Value;
use tonic::Status;

use crate::{
	cookies::Cookies,
	dto,
	error::ApiError,
	routes::{authorize_cancel, authorize_mutation, book::PageQuery, parse_body, require_token, required},
	state::AppState,
};

const POSITIONS_UNAVAILABLE: &str = "positions unavailable";

#[derive(Deserialize)]
pub struct ServiceQuery {
	service: Option<String>,
}

/// `?allocation=&from=&to=` — a history window over one allocation, unix seconds.
#[derive(Deserialize)]
pub struct HistoryQuery {
	allocation: Option<String>,
	from: Option<i64>,
	to: Option<i64>,
}

// ── allocations (the catalog of investable products) ─────────────────────────

/// `GET /api/allocations` — the investor-facing catalog: the `open` allocations the caller
/// may at least view. Each row carries `access` (the product's default) and `caller_access`
/// (what THIS investor holds) — the subscribe control keys off the latter. The unlisted
/// half (draft/closed/hidden) is admin-only and lives on the admin surface.
pub async fn list_allocations(State(st): State<AppState>, jar: Cookies) -> Result<Json<dto::AllocationList>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let list = st.grpc.list_allocations(&token, false).await.map_err(|s| ApiError::read(s, "allocations unavailable"))?;
	Ok(Json(list.into()))
}

/// `GET /api/allocations/detail?service=` — one allocation, in any state. An investor
/// holding units of a closed product still has to render it. A product hidden from this
/// investor is a 404, exactly as an unknown service is.
pub async fn get_allocation(State(st): State<AppState>, jar: Cookies, Query(q): Query<ServiceQuery>) -> Result<Json<dto::Allocation>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let allocation = st
		.grpc
		.get_allocation(&token, &q.service.unwrap_or_default())
		.await
		.map_err(|s| ApiError::read(s, "allocation unavailable"))?;
	Ok(Json(allocation.into()))
}

// ── funds ─────────────────────────────────────────────

/// `GET /api/funds/nav?service=` — the current NAV (price per share) of a fund.
pub async fn fund_nav(State(st): State<AppState>, jar: Cookies, Query(q): Query<ServiceQuery>) -> Result<Json<dto::FundNav>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let nav = st
		.grpc
		.fund_nav(&token, &q.service.unwrap_or_default())
		.await
		.map_err(|s| ApiError::read(s, "fund nav unavailable"))?;
	Ok(Json(nav.into()))
}

/// `GET /api/funds/nav/history?allocation=&from=&to=` — the valuation log of one
/// allocation over `[from, to]` (unix seconds; absent = all-time / now) plus the caller's
/// own participation through it: the two series of the dashboard's performance chart.
/// Keyed by the allocation, not the service, so a hidden allocation can serve its holders
/// the same way later. A seed-only fund answers empty `marks`, not an error.
pub async fn fund_nav_history(State(st): State<AppState>, jar: Cookies, Query(q): Query<HistoryQuery>) -> Result<Json<dto::FundNavHistory>, ApiError> {
	let allocation = q.allocation.filter(|a| !a.is_empty()).ok_or_else(|| ApiError::BadRequest("allocation is required".into()))?;
	let token = require_token(&st, &jar).await?;
	let req = iv::ListFundNavHistoryRequest {
		allocation,
		from: q.from.unwrap_or(0),
		to: q.to.unwrap_or(0),
	};
	let history = st.grpc.fund_nav_history(&token, req).await.map_err(|s| ApiError::read(s, "fund history unavailable"))?;
	Ok(Json(history.into()))
}

/// `GET /api/funds/fee-policy?service=` — what this fund charges. Not gated on holding a
/// position: the terms are part of deciding whether to buy in at all.
pub async fn fee_policy(State(st): State<AppState>, jar: Cookies, Query(q): Query<ServiceQuery>) -> Result<Json<dto::FeePolicy>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let policy = st
		.grpc
		.fee_policy(&token, &q.service.unwrap_or_default())
		.await
		.map_err(|s| ApiError::read(s, "fee policy unavailable"))?;
	Ok(Json(policy.into()))
}

/// `GET /api/funds/accrued-fees?service=` — what the caller's holding owes right now,
/// uncharged. The disclosure behind showing a position's value net of fees.
pub async fn accrued_fees(State(st): State<AppState>, jar: Cookies, Query(q): Query<ServiceQuery>) -> Result<Json<dto::AccruedFees>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let accrued = st
		.grpc
		.accrued_fees(&token, &q.service.unwrap_or_default())
		.await
		.map_err(|s| ApiError::read(s, "accrued fees unavailable"))?;
	Ok(Json(accrued.into()))
}

/// `GET /api/funds/positions` — the caller's fund positions.
pub async fn list_positions(State(st): State<AppState>, jar: Cookies) -> Result<Json<dto::PositionList>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let list = st.grpc.list_positions(&token).await.map_err(|s| ApiError::read(s, POSITIONS_UNAVAILABLE))?;
	Ok(Json(list.into()))
}

/// `GET /api/funds/property-exposure?service=` — the buildings behind the caller's position in
/// one fund: the `value` [`list_positions`] shows, times the weights analytics publishes. 503
/// `exposure_unavailable` rather than a figure the weights do not support.
pub async fn property_exposure(State(st): State<AppState>, jar: Cookies, Query(q): Query<ServiceQuery>) -> Result<Json<dto::PropertyExposure>, ApiError> {
	let service = ServiceId::parse(&q.service.unwrap_or_default())?;
	let token = require_token(&st, &jar).await?;
	let list = st.grpc.list_positions(&token).await.map_err(|s| ApiError::read(s, POSITIONS_UNAVAILABLE))?;
	let value = match list.positions.iter().find(|p| p.service == service.as_str()) {
		Some(position) => Usdt::parse_decimal(&position.value).map_err(|err| {
			tracing::error!(%service, error = %err, "invest-core sent a position value that is not an amount");
			ApiError::read(Status::internal("a malformed position value"), POSITIONS_UNAVAILABLE)
		})?,
		None => Usdt::ZERO,
	};
	let items = st.analytics.exposure(&service, value).await?;
	Ok(Json(dto::PropertyExposure {
		service: service.to_string(),
		items: items.into_iter().map(dto::BuildingExposure::from).collect(),
	}))
}

/// `GET /api/funds/redemptions?limit=&cursor=` — the caller's redemptions, newest first.
pub async fn list_redemptions(State(st): State<AppState>, jar: Cookies, Query(q): Query<PageQuery>) -> Result<Json<dto::RedemptionList>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let (limit, cursor) = q.page();
	let list = st.grpc.list_redemptions(&token, limit, cursor).await.map_err(|s| ApiError::read(s, "redemptions unavailable"))?;
	Ok(Json(list.into()))
}

/// `GET /api/funds/subscriptions?limit=&cursor=` — the caller's subscriptions in every state,
/// newest first. The answer to a subscribe is often `reserved`; this is where its end shows.
pub async fn list_subscriptions(State(st): State<AppState>, jar: Cookies, Query(q): Query<PageQuery>) -> Result<Json<dto::SubscriptionList>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let (limit, cursor) = q.page();
	let list = st
		.grpc
		.list_subscriptions(&token, limit, cursor)
		.await
		.map_err(|s| ApiError::read(s, "subscriptions unavailable"))?;
	Ok(Json(list.into()))
}

/// `GET /api/funds/fees?limit=&cursor=` — the caller's own fee statement, newest first.
pub async fn list_fees(State(st): State<AppState>, jar: Cookies, Query(q): Query<PageQuery>) -> Result<Json<dto::FeeAssessmentList>, ApiError> {
	let token = require_token(&st, &jar).await?;
	let (limit, cursor) = q.page();
	let list = st.grpc.list_fee_assessments(&token, limit, cursor).await.map_err(|s| ApiError::read(s, "fees unavailable"))?;
	Ok(Json(list.into()))
}

/// `POST /api/funds/subscribe` — a gated mutation: subscribe free balance into a fund (mint
/// units). Body `{service, amount, idempotency_key}`; a retry with the same key answers the
/// subscription the key already names.
pub async fn subscribe(State(st): State<AppState>, jar: Cookies, headers: HeaderMap, body: Bytes) -> Result<Json<dto::Subscription>, ApiError> {
	let token = authorize_mutation(&st, &jar, &headers).await?.access_token;
	let v = parse_body(&body);
	let (Some(service), Some(amount)) = (required(&v, "service"), required(&v, "amount")) else {
		return Err(ApiError::BadRequest("service and amount are required".into()));
	};
	let req = iv::SubscribeRequest {
		service,
		amount,
		idempotency_key: idempotency_key(&v)?,
	};
	Ok(Json(st.grpc.subscribe(&token, req).await?.into()))
}
/// `POST /api/funds/redeem` — a gated mutation: redeem units back to cash (accept-and-queue).
/// Body `{service, units, idempotency_key}`, keyed as [`subscribe`] is.
pub async fn redeem(State(st): State<AppState>, jar: Cookies, headers: HeaderMap, body: Bytes) -> Result<Json<dto::Redemption>, ApiError> {
	let token = authorize_mutation(&st, &jar, &headers).await?.access_token;
	let v = parse_body(&body);
	let (Some(service), Some(units)) = (required(&v, "service"), required(&v, "units")) else {
		return Err(ApiError::BadRequest("service and units are required".into()));
	};
	let req = iv::RedeemRequest {
		service,
		units,
		idempotency_key: idempotency_key(&v)?,
	};
	Ok(Json(st.grpc.redeem(&token, req).await?.into()))
}
/// `POST /api/funds/redemptions/cancel` — cancel a still-queued redemption: the units come back.
/// Behind [`authorize_cancel`], as invest-core admits a suspended caller here too.
pub async fn cancel_redemption(State(st): State<AppState>, jar: Cookies, headers: HeaderMap, body: Bytes) -> Result<Json<dto::Redemption>, ApiError> {
	let token = authorize_cancel(&st, &jar, &headers).await?.access_token;
	let Some(redemption_id) = required(&parse_body(&body), "redemption_id") else {
		return Err(ApiError::BadRequest("redemption_id is required".into()));
	};
	Ok(Json(st.grpc.cancel_redemption(&token, &redemption_id).await?.into()))
}
/// The key of a money request. Required and checked here: invest-core still takes a request
/// without one, and its retry would buy or redeem a second time.
pub fn idempotency_key(body: &Value) -> Result<String, ApiError> {
	let Some(key) = required(body, "idempotency_key") else {
		return Err(DomainError::refused(RefusalCode::InvalidIdempotencyKey, "idempotency_key is required").into());
	};
	RequestKey::parse(&key)?;
	Ok(key)
}

#[cfg(test)]
mod exposure_route_tests {
	// `Status` is a large error type tonic mandates in handler signatures.
	#![allow(clippy::result_large_err)]

	use std::{
		collections::HashMap,
		sync::{Arc, Mutex},
		time::{Duration, Instant},
	};

	use axum::{Router, extract::Path, http::StatusCode, response::IntoResponse, routing::get};
	use evconcierge_client::ClientTokens;
	use invest_contracts::invest::v1::funds_service_server::{FundsService, FundsServiceServer};
	use serde_json::json;
	use tonic::{Request as GrpcRequest, Response as GrpcResponse, transport::Server};
	use uuid::Uuid;

	use super::*;
	use crate::{
		now_secs,
		routes::test_support::{ACCESS_TOKEN, Harness, INVESTOR, Signed, request, serve_core, serve_http},
	};

	const URI: &str = "/cabinet/api/funds/property-exposure?service=quy-nhon";
	const OTHER_TOKEN: &str = "another-investors-token";
	const NOT_REACHED: &str = "the exposure reads positions alone";

	/// invest-core holding, per access token, the positions as (service, value).
	#[derive(Clone)]
	struct Positions(HashMap<&'static str, Vec<(&'static str, &'static str)>>);

	#[tonic::async_trait]
	impl FundsService for Positions {
		async fn list_positions(&self, request: GrpcRequest<iv::ListPositionsRequest>) -> Result<GrpcResponse<iv::PositionList>, Status> {
			let bearer = request.metadata().get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "));
			let held = bearer.and_then(|token| self.0.get(token)).ok_or_else(|| Status::unauthenticated("an unknown token"))?;
			let position = |(service, value): &(&str, &str)| iv::Position {
				service: (*service).into(),
				value: (*value).into(),
				..Default::default()
			};
			Ok(GrpcResponse::new(iv::PositionList {
				positions: held.iter().map(position).collect(),
			}))
		}

		async fn subscribe(&self, _: GrpcRequest<iv::SubscribeRequest>) -> Result<GrpcResponse<iv::Subscription>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn list_subscriptions(&self, _: GrpcRequest<iv::ListSubscriptionsRequest>) -> Result<GrpcResponse<iv::SubscriptionList>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn redeem(&self, _: GrpcRequest<iv::RedeemRequest>) -> Result<GrpcResponse<iv::Redemption>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn cancel_redemption(&self, _: GrpcRequest<iv::CancelRedemptionRequest>) -> Result<GrpcResponse<iv::Redemption>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn list_redemptions(&self, _: GrpcRequest<iv::ListRedemptionsRequest>) -> Result<GrpcResponse<iv::RedemptionList>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn settle_redemption(&self, _: GrpcRequest<iv::SettleRedemptionRequest>) -> Result<GrpcResponse<iv::Redemption>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn fail_redemption(&self, _: GrpcRequest<iv::FailRedemptionRequest>) -> Result<GrpcResponse<iv::Redemption>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn resolve_awaiting_redemption(&self, _: GrpcRequest<iv::ResolveAwaitingRedemptionRequest>) -> Result<GrpcResponse<iv::Redemption>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn list_redemption_queue(&self, _: GrpcRequest<iv::ListRedemptionQueueRequest>) -> Result<GrpcResponse<iv::RedemptionQueue>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn get_position(&self, _: GrpcRequest<iv::GetPositionRequest>) -> Result<GrpcResponse<iv::Position>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn get_fund_nav(&self, _: GrpcRequest<iv::GetFundNavRequest>) -> Result<GrpcResponse<iv::FundNav>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn list_fund_nav_history(&self, _: GrpcRequest<iv::ListFundNavHistoryRequest>) -> Result<GrpcResponse<iv::FundNavHistory>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}

		async fn post_fund_valuation(&self, _: GrpcRequest<iv::PostFundValuationRequest>) -> Result<GrpcResponse<iv::FundNav>, Status> {
			Err(Status::unimplemented(NOT_REACHED))
		}
	}

	/// How the fake analytics answers one of its two routes.
	#[derive(Clone)]
	enum Answer {
		Body(Value),
		Raw(&'static str),
		Fails,
		Stalls,
	}
	impl Answer {
		async fn respond(self) -> axum::response::Response {
			match self {
				Answer::Body(body) => Json(body).into_response(),
				Answer::Raw(text) => text.into_response(),
				Answer::Fails => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "code": "internal_error" }))).into_response(),
				Answer::Stalls => std::future::pending().await,
			}
		}
	}

	fn weights(rows: &[(&str, &str)]) -> Answer {
		let rows: Vec<_> = rows
			.iter()
			.map(|(slug, weight)| json!({ "building_slug": slug, "weight": weight, "as_of": "2026-12-24" }))
			.collect();
		Answer::Body(json!({ "service": "quy-nhon", "allocations": rows }))
	}

	fn buildings() -> Answer {
		Answer::Body(json!({ "buildings": [
			{ "slug": "tms", "name": "TMS Luxury Hotel & Residence", "floors": 42, "images": [] },
			{ "slug": "q1", "name": "Q1 Tower" },
		] }))
	}

	struct Fixture {
		h: Harness,
		signed: Signed,
		/// The paths analytics was asked for, in order.
		asked: Arc<Mutex<Vec<String>>>,
	}
	impl Fixture {
		async fn get(&self, uri: &str, signed: Option<&Signed>) -> (StatusCode, Value) {
			let (status, body, _) = self.h.send(request("GET", uri, signed, None, false)).await;
			(status, body)
		}

		async fn exposure(&self) -> (StatusCode, Value) {
			self.get(URI, Some(&self.signed)).await
		}

		fn asked(&self) -> usize {
			self.asked.lock().unwrap().len()
		}
	}

	/// The signed-in user's quy-nhon is worth `value`; another investor's, a thousand times as much
	/// as the usual one.
	async fn fixture(value: &'static str, allocations: Answer, names: Answer) -> Option<Fixture> {
		let core = Positions(HashMap::from([
			(ACCESS_TOKEN, vec![("arb", "7"), ("quy-nhon", value)]),
			(OTHER_TOKEN, vec![("quy-nhon", "1281250")]),
		]));
		let core = serve_core(Server::builder().add_service(FundsServiceServer::new(core))).await;
		let asked = Arc::new(Mutex::new(Vec::new()));
		let (by_service, by_list) = (asked.clone(), asked.clone());
		let analytics = Router::new()
			.route(
				"/api/analytics/public/allocations/{service}",
				get(async move |Path(service): Path<String>| {
					by_service.lock().unwrap().push(service);
					allocations.respond().await
				}),
			)
			.route(
				"/api/analytics/public/buildings",
				get(async move || {
					by_list.lock().unwrap().push("buildings".into());
					names.respond().await
				}),
			);
		let h = Harness::new(Some(core)).await?.with_analytics(serve_http(analytics).await);
		let signed = h.sign_in(INVESTOR).await;
		Some(Fixture { h, signed, asked })
	}

	fn unavailable((status, body): &(StatusCode, Value)) -> bool {
		*status == StatusCode::SERVICE_UNAVAILABLE && body["code"] == "exposure_unavailable" && body["error"].is_string() && body.get("items").is_none()
	}

	#[tokio::test]
	async fn the_position_is_split_by_the_weights() {
		let Some(f) = fixture("1281.250000000000000003", weights(&[("tms", "0.2500"), ("q1", "0.0005")]), buildings()).await else {
			return;
		};
		assert_eq!(
			f.exposure().await,
			(
				StatusCode::OK,
				json!({ "service": "quy-nhon", "items": [
					{ "building_slug": "tms", "name": "TMS Luxury Hotel & Residence", "weight": "0.2500", "value": "320.3125", "as_of": "2026-12-24" },
					{ "building_slug": "q1", "name": "Q1 Tower", "weight": "0.0005", "value": "0.640625", "as_of": "2026-12-24" },
				] })
			)
		);
	}

	/// The weights are shared between callers; the position never is, and no parameter names one.
	#[tokio::test]
	async fn each_caller_sees_their_own_position() {
		let Some(f) = fixture("1281.25", weights(&[("tms", "0.2500")]), buildings()).await else {
			return;
		};
		let other = ClientTokens {
			user_id: Uuid::from_u128(2),
			access_token: OTHER_TOKEN.into(),
			access_expires_at: now_secs() + 300,
			refresh_token: format!("refresh-{}", Uuid::new_v4()),
			refresh_expires_at: now_secs() + 86_400,
		};
		let cookie = f.h.state.sessions.open(&other, now_secs()).await.unwrap().cookie;
		let other = Signed {
			cookie: format!("invest_session={cookie}"),
			session: cookie,
		};
		for _ in 0..2 {
			assert_eq!(f.exposure().await.1["items"][0]["value"], "320.3125");
			assert_eq!(f.get(URI, Some(&other)).await.1["items"][0]["value"], "320312.5");
		}
		let named = format!("{URI}&user_id={}", Uuid::from_u128(2));
		assert_eq!(f.get(&named, Some(&f.signed)).await.1["items"][0]["value"], "320.3125");
		assert_eq!(f.asked(), 2, "one read of the weights and one of the names serve every request");
	}

	#[tokio::test]
	async fn a_guest_and_a_malformed_service_reach_nothing() {
		let Some(f) = fixture("1", weights(&[("tms", "0.2500")]), buildings()).await else { return };
		let (status, body) = f.get(URI, None).await;
		assert_eq!((status, body["code"].as_str()), (StatusCode::UNAUTHORIZED, Some("unauthenticated")));
		for query in ["", "?service=", "?service=..%2Fbuildings", "?service=a%0d%0ab", "?service=a%20b"] {
			let (status, body) = f.get(&format!("/cabinet/api/funds/property-exposure{query}"), Some(&f.signed)).await;
			assert_eq!((status, body["code"].as_str()), (StatusCode::BAD_REQUEST, Some("bad_request")), "{query}");
		}
		assert_eq!(f.asked(), 0);
	}

	#[tokio::test]
	async fn nothing_held_or_nothing_allocated_is_an_empty_answer() {
		let empty = |service: &str| (StatusCode::OK, json!({ "service": service, "items": [] }));
		let Some(f) = fixture("0", Answer::Fails, Answer::Fails).await else { return };
		assert_eq!(f.exposure().await, empty("quy-nhon"));
		assert_eq!(f.get("/cabinet/api/funds/property-exposure?service=not-held", Some(&f.signed)).await, empty("not-held"));
		assert_eq!(f.asked(), 0, "a holding of nothing needs no weights");

		let f = fixture("10", weights(&[]), Answer::Fails).await.unwrap();
		assert_eq!(f.exposure().await, empty("quy-nhon"), "and no weights need no names");
	}

	#[tokio::test]
	async fn a_building_analytics_does_not_list_is_left_out() {
		let Some(f) = fixture("10", weights(&[("ghost", "0.5000"), ("q1", "0.1000")]), buildings()).await else {
			return;
		};
		let (status, body) = f.exposure().await;
		assert_eq!(status, StatusCode::OK);
		assert_eq!(body["items"].as_array().unwrap().len(), 1);
		assert_eq!((&body["items"][0]["building_slug"], &body["items"][0]["value"]), (&json!("q1"), &json!("1")));
	}

	#[tokio::test]
	async fn weights_that_cannot_be_right_show_no_money_at_all() {
		for bad in [
			weights(&[("q1", "0.1000"), ("tms", "-0.1000")]),
			weights(&[("q1", "0.1000"), ("tms", "1.0001")]),
			weights(&[("q1", "0.1000"), ("tms", "a tenth")]),
			weights(&[("q1", "0.5000"), ("tms", "0.5001")]),
			Answer::Body(json!({ "service": "arb", "allocations": [] })),
			Answer::Body(json!({ "allocations": [] })),
			Answer::Raw("<html>not found</html>"),
			Answer::Fails,
		] {
			let Some(f) = fixture("10", bad, buildings()).await else { return };
			let answer = f.exposure().await;
			assert!(unavailable(&answer), "{answer:?}");
			assert!(unavailable(&f.exposure().await));
			assert_eq!(f.asked(), 1, "the failure is remembered");
		}
		for names in [Answer::Body(json!({ "buildings": [{ "slug": "q1" }] })), Answer::Fails] {
			let Some(f) = fixture("10", weights(&[("q1", "0.1000")]), names).await else { return };
			assert!(unavailable(&f.exposure().await));
		}
	}

	#[tokio::test]
	async fn analytics_down_slow_or_not_configured_is_a_503_in_time() {
		let Some(f) = fixture("10", Answer::Stalls, buildings()).await else { return };
		let started = Instant::now();
		assert!(unavailable(&f.exposure().await));
		assert!(started.elapsed() < Duration::from_secs(4), "{:?}", started.elapsed());

		let mut f = fixture("10", weights(&[]), buildings()).await.unwrap();
		f.h = f.h.with_analytics("127.0.0.1:1".parse().unwrap());
		assert!(unavailable(&f.exposure().await), "refused connection");
		f.h.state.analytics = Arc::new(crate::analytics::Analytics::from_base_url(None).unwrap());
		f.h.app = crate::routes::router(f.h.state.clone());
		assert!(unavailable(&f.exposure().await), "no ANALYTICS_BASE_URL");
	}

	/// invest-core's failure is the positions' own, not analytics'.
	#[tokio::test]
	async fn a_position_that_cannot_be_read_is_not_blamed_on_analytics() {
		let Some(f) = fixture("a lot", weights(&[("tms", "0.2500")]), buildings()).await else {
			return;
		};
		let (status, body) = f.exposure().await;
		assert_eq!((status, body["code"].as_str()), (StatusCode::BAD_GATEWAY, Some("upstream_failed")));
		assert_eq!(f.asked(), 0);
	}
}
