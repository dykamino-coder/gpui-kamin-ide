//! Where the ring waits for the chat in the window of the program.

use crate::activity::PanelSlot;
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_view_of, page_of_tool};
use crate::probe::registry::bounds_of;
use crate::root::RootView;

/// The place where the open chat is to come, by name and in the window.
/// `None`: there is none, or it is not known yet.
pub(super) fn place(root: &RootView) -> Option<(String, [f32; 4])> {
    let open = root.sessions.as_ref()?.active_session_id.as_deref()?;
    let name = if root.zen_shown() {
        chat_view_of(open)
    } else {
        // The panel is there from the first picture, its page comes later.
        let tool = root.activity.state(PanelSlot::Main).active.as_deref()?;
        if page_of_tool(tool) != Some(CHAT_VIEW_ID) {
            return None;
        }
        "main".to_owned()
    };
    let at = bounds_of(&name)?;
    Some((name, at))
}

pub(super) fn moved(from: [f32; 4], name: &str) -> bool {
    bounds_of(name).is_none_or(|to| apart(from, to))
}

fn apart(from: [f32; 4], to: [f32; 4]) -> bool {
    let mut sides = from.iter().zip(to);
    sides.any(|(from, to)| (from - to).abs() > 2.0)
}

/// The middle of the ring in a panel, and its radius there, all in pixels: where
/// the sign of the wait is, which the ring stands for, and over all of it.
/// `None`: the panel is too small.
pub(super) fn spot([x, y, w, h]: [f32; 4], scale: f32) -> Option<((f32, f32), f32)> {
    let high = h - kamin_metrics::WAIT_FOOT;
    let least = w.min(high);
    (least >= 180.0).then(|| {
        let middle = ((x + w / 2.0) * scale, (y + high / 2.0) * scale);
        (middle, (least * 0.36).min(100.0) * scale)
    })
}

/// The top of the notices where they reach the ring: they are worth more, and
/// the window that draws them is below it.
pub(super) fn notices(((x, y), radius): ((f32, f32), f32), scale: f32) -> Option<f32> {
    let notices = bounds_of("ov-toasts")?.map(|at| at * scale);
    meets(notices, (x, y), radius * 1.1).then_some(notices[1])
}

fn meets([left, top, w, h]: [f32; 4], (x, y): (f32, f32), radius: f32) -> bool {
    let (near, far) = (x.clamp(left, left + w), y.clamp(top, top + h));
    (near - x).hypot(far - y) < radius
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ring_stands_for_the_sign_of_the_wait_and_within_the_panel() {
        let (middle, radius) = spot([300.0, 60.0, 500.0, 625.0], 1.25).unwrap();
        assert_eq!(middle, (687.5, 387.5));
        assert_eq!(radius, 125.0);
        let (_, radius) = spot([0.0, 0.0, 240.0, 1200.0], 1.0).unwrap();
        assert!(radius < 120.0);
        assert!(spot([0.0, 0.0, 900.0, 240.0], 1.0).is_none());
    }

    #[test]
    fn a_notice_that_reaches_the_ring_is_noticed() {
        let ring = ((612.0, 353.0), 100.0);
        assert!(!meets([523.0, 472.0, 350.0, 122.0], ring.0, ring.1));
        assert!(meets([523.0, 380.0, 350.0, 214.0], ring.0, ring.1));
    }

    #[test]
    fn a_panel_that_goes_elsewhere_is_noticed() {
        let at = [10.0, 10.0, 400.0, 500.0];
        assert!(!apart(at, [10.5, 10.0, 400.0, 499.5]));
        assert!(apart(at, [60.0, 10.0, 350.0, 500.0]));
        assert!(moved(at, "no such panel"));
    }
}
