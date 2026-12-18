//! Temporary producer counts, allocated only for a subscribed why journal.

use crate::dom::BoxId;
use std::collections::HashMap;

#[derive(Debug, Default)]
pub(super) struct Trace(HashMap<BoxId, Entry>);

#[derive(Debug, Default)]
struct Entry {
    counts: [usize; 3],
    inline: [usize; 3],
    site: Option<&'static std::panic::Location<'static>>,
    route: Option<&'static str>,
}

impl Trace {
    pub(super) fn clear(&mut self) {
        self.0.clear();
    }

    pub(super) fn wrapped(&mut self, owner: BoxId) {
        if kamin_style::journal::enabled() {
            self.0.entry(owner).or_default().counts[0] += 1;
        }
    }

    pub(super) fn requested(&mut self, owner: BoxId) {
        if kamin_style::journal::enabled() {
            let phase = if gpui::solved_layout_measure() { 1 } else { 2 };
            self.0.entry(owner).or_default().counts[phase] += 1;
        }
    }

    pub(super) fn counts(&self, owner: BoxId) -> [usize; 3] {
        self.0
            .get(&owner)
            .map(|entry| entry.counts)
            .unwrap_or_default()
    }

    pub(super) fn named(&mut self, owner: BoxId, site: &'static std::panic::Location<'static>) {
        if kamin_style::journal::enabled() {
            self.0.entry(owner).or_default().site = Some(site);
        }
    }

    pub(super) fn site(&self, owner: BoxId) -> Option<&'static std::panic::Location<'static>> {
        self.0.get(&owner).and_then(|entry| entry.site)
    }

    pub(super) fn route(&self, owner: BoxId) -> Option<&'static str> {
        self.0.get(&owner).and_then(|entry| entry.route)
    }

    pub(super) fn inline(&self, owner: BoxId) -> [usize; 3] {
        self.0
            .get(&owner)
            .map(|entry| entry.inline)
            .unwrap_or_default()
    }
}

pub(crate) fn inline_span(opts: &crate::layout::options::RenderOpts, owner: BoxId) {
    if kamin_style::journal::enabled()
        && let Some(capture) = &opts.frag.layout_capture
    {
        let capture: &super::LayoutCapture = capture;
        capture
            .0
            .borrow_mut()
            .trace
            .0
            .entry(owner)
            .or_default()
            .inline[2] += 1;
    }
}

/// Identify the last inline producer stage without retaining a second geometry tree.
pub fn inline_route(
    pieces: &[crate::text::inline::Piece],
    opts: &crate::layout::options::RenderOpts,
    route: &'static str,
) {
    if !kamin_style::journal::enabled() {
        return;
    }
    let Some(capture) = &opts.frag.layout_capture else {
        return;
    };
    let boxes = opts.cx.doc().boxes.borrow();
    let capture: &super::LayoutCapture = capture;
    let mut captured = capture.0.borrow_mut();
    for piece in pieces {
        if let crate::text::inline::Piece::Text { text, style } = piece
            && text.is_empty()
            && let Some((marker, start, _)) = style.reset_context.spacer_edge
            && let Some(owner) = boxes.marker_box(marker)
        {
            let entry = captured.trace.0.entry(owner).or_default();
            entry.route = Some(route);
            if route == "text_output" {
                entry.inline[usize::from(!start)] += 1;
            }
        }
    }
}
