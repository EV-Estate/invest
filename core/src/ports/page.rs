//! One page of a list that grows without bound — the same shape on every such port.
//!
//! The cursor is the id of the last row handed out: a page continues after that row's place
//! in the list's order, so rows arriving at the head shift nothing and rows sharing a
//! timestamp are neither repeated nor lost.

use invest_domain::error::{DomainError, RefusalCode};
use uuid::Uuid;

/// Which page a caller asked for.
#[derive(Clone, Copy, Debug, Default)]
pub struct PageRequest {
	limit: u32 = Self::DEFAULT_LIMIT,
	cursor: Option<Uuid> = None,
}

impl PageRequest {
	pub const DEFAULT_LIMIT: u32 = 100;
	pub const MAX_LIMIT: u32 = 200;

	/// The wire form: a `limit` of 0 is the default and one past the cap is the cap; an empty
	/// `cursor` is the first page.
	pub fn parse(limit: u32, cursor: &str) -> Result<Self, DomainError> {
		Ok(Self {
			limit: if limit == 0 { Self::DEFAULT_LIMIT } else { limit.min(Self::MAX_LIMIT) },
			cursor: if cursor.is_empty() {
				None
			} else {
				Some(Uuid::parse_str(cursor).map_err(|_| unknown_cursor())?)
			},
		})
	}

	/// How many rows to read: one past the page, which says whether another follows.
	pub fn rows(&self) -> i64 {
		i64::from(self.limit) + 1
	}

	pub fn cursor(&self) -> Option<Uuid> {
		self.cursor
	}

	/// The page `rows` make up, for a list whose rows never leave it. A cursor is handed out
	/// only while a row follows it, so nothing after a cursor means it names no row of this
	/// list — another caller's, or an invented one.
	pub fn page<T>(&self, rows: Vec<T>, id: impl Fn(&T) -> Uuid) -> Result<Page<T>, DomainError> {
		if rows.is_empty() && self.cursor.is_some() {
			return Err(unknown_cursor());
		}
		Ok(self.cut(rows, id))
	}

	/// [`Self::page`] for a list whose rows do leave it: the adapter checks the cursor itself.
	pub fn cut<T>(&self, mut rows: Vec<T>, id: impl Fn(&T) -> Uuid) -> Page<T> {
		let limit = self.limit as usize;
		let more = rows.len() > limit;
		rows.truncate(limit);
		let next = if more { rows.last().map(id) } else { None };
		Page { items: rows, next }
	}
}

#[derive(Debug)]
pub struct Page<T> {
	pub items: Vec<T>,
	/// The cursor of the next page; `None` on the last one.
	pub next: Option<Uuid>,
}

impl<T> Page<T> {
	/// `next` as the wire has it: empty on the last page.
	pub fn next_cursor(&self) -> String {
		self.next.map(|id| id.to_string()).unwrap_or_default()
	}
}

pub fn unknown_cursor() -> DomainError {
	DomainError::refused(RefusalCode::InvalidCursor, "the cursor names no row of this list — start from the first page")
}

#[cfg(test)]
mod tests {
	use super::*;

	fn ids(n: u128) -> Vec<Uuid> {
		(1..=n).map(Uuid::from_u128).collect()
	}

	#[test]
	fn the_limit_defaults_and_is_capped() {
		assert_eq!(PageRequest::parse(0, "").unwrap().rows(), i64::from(PageRequest::DEFAULT_LIMIT) + 1);
		assert_eq!(PageRequest::parse(7, "").unwrap().rows(), 8);
		assert_eq!(PageRequest::parse(u32::MAX, "").unwrap().rows(), i64::from(PageRequest::MAX_LIMIT) + 1);
	}

	#[test]
	fn a_cursor_is_handed_out_only_while_a_row_follows() {
		let request = PageRequest::parse(2, "").unwrap();
		let full = request.page(ids(3), |id| *id).unwrap();
		assert_eq!((full.items.len(), full.next), (2, Some(Uuid::from_u128(2))));
		let exact = request.page(ids(2), |id| *id).unwrap();
		assert_eq!((exact.items.len(), exact.next), (2, None), "a page that ends the list promises no other");
		assert!(request.page(Vec::<Uuid>::new(), |id| *id).unwrap().next.is_none(), "an empty list is a page");
	}

	#[test]
	fn a_cursor_that_names_nothing_is_refused() {
		let refused = |err: DomainError| {
			matches!(
				err,
				DomainError::Refused {
					code: RefusalCode::InvalidCursor,
					..
				}
			)
		};
		assert!(refused(PageRequest::parse(0, "page-2").unwrap_err()));
		let request = PageRequest::parse(0, &Uuid::from_u128(9).to_string()).unwrap();
		assert!(refused(request.page(Vec::<Uuid>::new(), |id| *id).unwrap_err()));
	}
}
