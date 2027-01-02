//! Where the ring waits for the chat in the window of the program.

use crate::activity::PanelSlot;
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_view_of, page_of_tool};
use crate::root::RootView;

/// The name of the place where the open chat is to come. `None`: nowhere.
pub(super) fn page(root: &RootView) -> Option<String> {
    let open = root.sessions.as_ref()?.active_session_id.as_deref()?;
    if root.zen_shown() {
        return Some(chat_view_of(open));
    }
    // The panel is there from the first picture, its page comes later.
    let tool = root.activity.state(PanelSlot::Main).active.as_deref()?;
    (page_of_tool(tool) == Some(CHAT_VIEW_ID)).then(|| "main".to_owned())
}

pub(super) fn stands(place: &str) -> Option<[f32; 4]> {
    crate::probe::registry::bounds_of(place)
}

/// The middle of the ring in a panel, and how large it is there of `radius`,
/// all in pixels. `None`: the panel is too small for it.
pub(super) fn place([x, y, w, h]: [f32; 4], scale: f32, radius: f32) -> Option<((f32, f32), f32)> {
    let least = w.min(h);
    (least >= 180.0).then(|| {
        let small = (least * 0.22).min(112.0) * scale;
        let middle = ((x + w / 2.0) * scale, (y + h / 2.0) * scale);
        (middle, (small / radius).min(1.0))
    })
}

pub(super) fn moved(from: Option<[f32; 4]>, to: Option<[f32; 4]>) -> bool {
    let (Some(from), Some(to)) = (from, to) else {
        return from != to;
    };
    from.iter()
        .zip(to)
        .any(|(from, to)| (from - to).abs() > 2.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ring_waits_in_the_middle_of_the_panel_and_within_it() {
        let (middle, size) = place([300.0, 60.0, 500.0, 600.0], 1.25, 310.0).unwrap();
        assert_eq!(middle, (687.5, 450.0));
        assert!(310.0 * size <= 0.25 * 500.0 * 1.25);
        let (_, size) = place([0.0, 0.0, 2000.0, 1000.0], 1.0, 100.0).unwrap();
        assert_eq!(size, 1.0, "it is never enlarged");
        assert!(place([0.0, 0.0, 900.0, 120.0], 1.0, 200.0).is_none());
    }

    #[test]
    fn a_panel_that_goes_away_or_elsewhere_is_noticed() {
        let at = Some([10.0, 10.0, 400.0, 500.0]);
        assert!(!moved(at, Some([10.5, 10.0, 400.0, 499.5])));
        assert!(moved(at, Some([60.0, 10.0, 350.0, 500.0])));
        assert!(moved(at, None));
    }
}
