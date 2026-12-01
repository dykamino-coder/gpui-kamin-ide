//! What starts work again: the source of the marks being applied (a guard
//! around a revision, on its own thread) and the document's `request_layout`
//! calls of a draw with what laid it out again: gpui's own `layout_retry`
//! events (`Window::update_layout_input`), so no input can stay unnamed.

use super::{LEDGER, enabled, kept_here};
use gpui::dirty_sources::trace;
use std::cell::Cell;
use std::panic::Location;

/// `request_layout` calls kept between two takes.
const CALLS: usize = 16;

thread_local! {
    /// The source of the records this thread makes (`Source`).
    static SOURCE: Cell<&'static str> = const { Cell::new("frame") };
    /// gpui's frame events pushed before the last `request_layout` call.
    static CALLED_AT: Cell<u64> = const { Cell::new(0) };
}

/// One `request_layout` of a document in a draw.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LayoutCall {
    /// The draw it belongs to (`super::Draw::draw`).
    pub draw: u64,
    /// 1 for the first call of the draw.
    pub call: u32,
    /// `draw` (or the input that asked for the draw) for the first call;
    /// the layout inputs gpui saw change for a repeat.
    pub initiator: String,
    pub site: &'static Location<'static>,
}

/// The source of records made on this thread now.
pub(super) fn current() -> &'static str {
    SOURCE.get()
}

/// The mark being applied while it lives (`state:hover`, `attr`, …).
#[must_use = "the source holds while the guard lives"]
pub struct Source(Option<&'static str>);

/// Name the source of the records this thread makes until the guard drops.
pub fn source(name: &'static str) -> Source {
    Source(enabled().then(|| SOURCE.replace(name)))
}

impl Drop for Source {
    fn drop(&mut self) {
        if let Some(previous) = self.0 {
            SOURCE.set(previous);
        }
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

/// The `layout_retry` events gpui recorded since the last call.
fn retries() -> Option<String> {
    let events = trace::since("layout_retry", CALLED_AT.get());
    let named: Vec<String> = (events.iter())
        .map(|e| {
            let site = format!("{}:{}", e.site.file(), e.site.line()).replace('\\', "/");
            format!("layout_retry at {site}: {}", e.detail)
        })
        .collect();
    (!named.is_empty()).then(|| named.join("; "))
}

/// The document's `call`-th `request_layout` of a draw, made at the caller.
#[track_caller]
pub fn layout_call(call: u32) {
    if enabled() && kept_here() {
        let site = Location::caller();
        let retried = (call > 1).then(retries).flatten();
        CALLED_AT.set(trace::pushed());
        let mut l = LEDGER.lock();
        let request = if call == 1 { l.request.take() } else { None };
        let initiator = match (call, retried) {
            (1, _) => request.unwrap_or_else(|| "draw".to_owned()),
            (_, Some(retried)) => retried,
            (_, None) => "repeat in the same draw; gpui traced no layout input".to_owned(),
        };
        l.open.calls += 1;
        let draw = l.draw;
        match l.taken.layout_calls.len() < CALLS {
            true => l.taken.layout_calls.push(LayoutCall {
                draw,
                call,
                initiator,
                site,
            }),
            false => l.taken.layout_calls_more += 1,
        }
    }
}
