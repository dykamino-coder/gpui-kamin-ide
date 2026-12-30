//! Границы прокрутки живут только до смены документа. Они не часть снимка
//! расширения и не попадают в журнал, историю или сообщение движку.

use super::super::{webview_documents, webview_owner};
use super::STATES;
use gpui::DevicePixels;
use serde::Deserialize;
use serde_json::Value;
use std::ops::Range;

#[derive(Clone, Copy, Default, Deserialize)]
pub(super) struct Edges {
    #[serde(skip)]
    sequence: u64,
    height: i32,
    top: i32,
    bottom: i32,
    above: i32,
    below: i32,
}

pub(crate) fn enabled(id: &str) -> bool {
    cfg!(windows)
        && (id == webview_documents::CHAT_VIEW_ID || webview_documents::chat_of(id).is_some())
        && !crate::web::sw_mode()
        && !crate::web::software_render()
}

impl Edges {
    fn pixels(self, height: i32) -> Option<[Range<DevicePixels>; 2]> {
        // A resize and its page frame can reach the window in either order.
        // Allow the same rounding error as the CEF frame size check.
        if self.height.abs_diff(height) > 2
            || self.top < 0
            || self.bottom > self.height
            || self.bottom.saturating_sub(self.top) < 64
            || !(0..=32).contains(&self.above)
            || !(0..=32).contains(&self.below)
            || self.above + self.below == 0
        {
            return None;
        }
        Some([
            DevicePixels(self.top)..DevicePixels(self.top + self.above),
            DevicePixels(self.bottom - self.below)..DevicePixels(self.bottom),
        ])
    }
}

pub(crate) fn interval(id: &str, height: i32) -> Option<[Range<DevicePixels>; 2]> {
    if !enabled(id) {
        return None;
    }
    let key = webview_owner::key(id);
    STATES.lock().ok()?.get(&key)?.edges.pixels(height)
}

pub(crate) fn receive(message: &Value) -> &'static str {
    let (Some(id), Some(document), Some(sequence), Ok(mut edges)) = (
        message["__view"].as_str(),
        message["document"].as_u64(),
        message["sequence"].as_u64(),
        Edges::deserialize(&message["__kaminFeedEdges"]),
    ) else {
        return "rejected";
    };
    if !enabled(id) {
        return "rejected";
    }
    let key = webview_owner::key(id);
    let mut states = STATES.lock().unwrap();
    let Some(snapshot) = states.get_mut(&key) else {
        return "cancelled";
    };
    if snapshot.document != document || sequence <= snapshot.edges.sequence {
        return "cancelled";
    }
    edges.sequence = sequence;
    snapshot.edges = edges;
    drop(states);
    crate::web::repaint_requested();
    "ok"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_edges_with_more_rows_on_the_other_side_fade() {
        let mut edges = Edges {
            height: 720,
            top: 57,
            bottom: 601,
            ..Default::default()
        };
        assert_eq!(edges.pixels(720), None);
        edges.below = 6;
        assert_eq!(
            edges.pixels(720),
            Some([
                DevicePixels(57)..DevicePixels(57),
                DevicePixels(595)..DevicePixels(601)
            ])
        );
        edges.above = 32;
        edges.below = 0;
        assert_eq!(
            edges.pixels(720),
            Some([
                DevicePixels(57)..DevicePixels(89),
                DevicePixels(601)..DevicePixels(601)
            ])
        );
        assert_eq!(edges.pixels(718), edges.pixels(720));
        assert_eq!(edges.pixels(717), None);
        assert_eq!(edges.pixels(600), None);
        edges.above = 33;
        assert_eq!(edges.pixels(720), None);
        edges.above = 1;
        edges.bottom = 12;
        assert_eq!(edges.pixels(720), None);
    }
}
