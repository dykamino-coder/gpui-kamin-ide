//! What starts work again: the source of the marks being applied (a guard
//! around a revision) and the document's `request_layout` calls of a draw
//! with the layout input that laid it out again.

use super::{LEDGER, enabled, kept_here};
use std::panic::Location;

/// `request_layout` calls kept between two takes.
const CALLS: usize = 16;

/// One `request_layout` of a document in a draw.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LayoutCall {
    /// 1 for the first call of the draw.
    pub call: u32,
    /// `draw`, or the layout input whose change laid the draw out again.
    pub initiator: String,
    pub site: &'static Location<'static>,
}

/// The mark being applied while it lives (`state:hover`, `attr`, …).
#[must_use = "the source holds while the guard lives"]
pub struct Source(Option<&'static str>);

/// Name the source of the records made until the guard drops.
pub fn source(name: &'static str) -> Source {
    if !enabled() {
        return Source(None);
    }
    Source(Some(std::mem::replace(&mut LEDGER.lock().source, name)))
}

impl Drop for Source {
    fn drop(&mut self) {
        if let Some(previous) = self.0 {
            LEDGER.lock().source = previous;
        }
    }
}

/// A layout input changed at the caller: the draw lays its roots out again.
#[track_caller]
#[inline]
pub fn layout_input(detail: impl FnOnce() -> String) {
    if enabled() && kept_here() {
        let site = Location::caller();
        let text = format!(
            "layout_input {} at {}:{}",
            detail(),
            site.file(),
            site.line()
        );
        LEDGER.lock().input = Some(text.replace('\\', "/"));
    }
}

/// An input at the caller asked for the next draw (a hover the pointer
/// changed): the first `request_layout` of that draw names it.
#[track_caller]
#[inline]
pub fn draw_request(detail: impl FnOnce() -> String) {
    if enabled() && kept_here() {
        let site = Location::caller();
        let text = format!("draw after {} at {}:{}", detail(), site.file(), site.line());
        LEDGER.lock().request = Some(text.replace('\\', "/"));
    }
}

/// The document's `call`-th `request_layout` of a draw, made at the caller.
#[track_caller]
pub fn layout_call(call: u32) {
    if enabled() && kept_here() {
        let site = Location::caller();
        let mut l = LEDGER.lock();
        let request = if call == 1 { l.request.take() } else { None };
        let initiator = match (call, l.input.take()) {
            (1, _) => request.unwrap_or_else(|| "draw".to_owned()),
            (_, Some(input)) => input,
            (_, None) => "repeat in the same draw, no layout input recorded".to_owned(),
        };
        l.frame_calls += 1;
        match l.taken.layout_calls.len() < CALLS {
            true => l.taken.layout_calls.push(LayoutCall {
                call,
                initiator,
                site,
            }),
            false => l.taken.layout_calls_more += 1,
        }
    }
}
