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
    above: bool,
    below: bool,
}

pub(crate) fn enabled(id: &str) -> bool {
    cfg!(windows)
        && (id == webview_documents::CHAT_VIEW_ID || webview_documents::chat_of(id).is_some())
        && !crate::web::sw_mode()
        && !crate::web::software_render()
}

impl Edges {
    fn pixels(self, height: i32) -> Option<Range<DevicePixels>> {
        // A resize and its page frame can reach the window in either order.
        if self.height.abs_diff(height) > 1
            || self.top < 0
            || self.bottom > self.height
            || self.bottom.saturating_sub(self.top) < 64
            || !(self.above || self.below)
        {
            return None;
        }
        let top = if self.above { self.top } else { -height };
        let bottom = if self.below { self.bottom } else { height * 2 };
        Some(DevicePixels(top)..DevicePixels(bottom))
    }
}

pub(crate) fn interval(id: &str, height: i32) -> Option<Range<DevicePixels>> {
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
        edges.below = true;
        assert_eq!(
            edges.pixels(720),
            Some(DevicePixels(-720)..DevicePixels(601))
        );
        edges.above = true;
        assert_eq!(edges.pixels(720), Some(DevicePixels(57)..DevicePixels(601)));
        edges.below = false;
        assert_eq!(
            edges.pixels(720),
            Some(DevicePixels(57)..DevicePixels(1440))
        );
        assert_eq!(edges.pixels(600), None);
        edges.bottom = 12;
        assert_eq!(edges.pixels(720), None);
    }
}
