//! Synthetic snapshots exercise the same adapter as a settled frame.
use super::*;
use gpui::{AppContext as _, TestAppContext};

#[gpui::test]
fn panel_scale_replays_all_sessions_from_the_same_window(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, _| {
        root.layout.sidebar_width_px = 243.;
        root.layout.right_panel_width_px = 320.;
        let beta = root.layout.clone();
        root.settle_panel_widths(1200.);
        root.settle_panel_widths(1800.);
        assert_eq!(root.panel_widths(), (365., 480.));
        root.layout = beta;
        assert_eq!(root.panel_widths(), (365., 480.));
    });
}

#[gpui::test]
fn panel_scale_round_trip_preserves_original_pixels(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, _| {
        root.layout.sidebar_width_px = 243.;
        root.settle_panel_widths(1800.);
        root.settle_panel_widths(900.);
        root.settle_panel_widths(1800.);
        assert_eq!(root.panel_widths().0, 243.);
    });
}

#[gpui::test]
fn panel_scale_reloads_after_drag_in_a_different_window(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, _| {
        root.layout.sidebar_width_px = 240.;
        root.layout.right_panel_width_px = 320.;
        root.settle_panel_widths(1200.);
        let alpha = root.layout.clone();
        root.begin_panel_resize(1800.);
        root.layout.sidebar_width_px = 450.;
        let beta = serde_json::to_value(&root.layout).unwrap();
        root.layout = alpha;
        assert_eq!(root.panel_widths(), (360., 480.));
        root.settle_panel_widths(1200.);
        root.layout = serde_json::from_value(beta).unwrap();
        assert_eq!(root.panel_widths(), (300., 320.));
    });
}

#[gpui::test]
fn panel_scale_resizing_one_side_does_not_commit_the_other_floor(cx: &mut TestAppContext) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, _| {
        root.layout.right_panel_width_px = 173.;
        root.settle_panel_widths(1800.);
        root.begin_panel_resize(900.);
        assert_eq!(root.panel_widths().1, m::PANEL_MIN_SIZE);
        root.layout.sidebar_width_px = 201.;
        root.settle_panel_widths(1800.);
        assert_eq!(root.panel_widths(), (402., 173.));
    });
}
