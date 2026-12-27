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

fn startup(cx: &mut TestAppContext, expanded: bool, check: impl FnOnce(&mut RootView)) {
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let view = cx.new(|cx| RootView::initial_state(tx, cx));
    view.update(cx, |root, _| {
        root.layout.sidebar_width_px = 387.;
        root.layout.right_panel_width_px = 550.;
        root.layout.panel_viewport_width_px = None;
        root.expect_placement(expanded);
        check(root)
    });
}
fn settled(root: &mut RootView, w: f32, visible: bool, expanded: bool, dispatched: bool) {
    if root.placement_ready(visible, expanded, dispatched) {
        root.settle_panel_widths(w);
    }
}

#[gpui::test]
fn placement_maximized_first_windowed_size_is_not_a_reference(cx: &mut TestAppContext) {
    startup(cx, true, |r| {
        for _ in 0..5 {
            settled(r, 1285.6, true, false, false)
        }
        assert!(r.layout.panel_viewport_width_px.is_none());
        settled(r, 2048., true, true, true);
        assert_eq!(r.panel_widths(), (387., 550.));
        assert_eq!(r.layout.panel_viewport_width_px, Some(2048.));
    });
}

#[gpui::test]
fn placement_windowed_is_immediately_eligible(cx: &mut TestAppContext) {
    startup(cx, false, |r| {
        settled(r, 1280., true, false, false);
        assert_eq!(r.layout.panel_viewport_width_px, Some(1280.));
        settled(r, 2048., true, true, true);
        assert_eq!(r.panel_widths(), (619., 880.));
    });
}

#[gpui::test]
fn placement_restoring_down_uses_the_maximized_origin(cx: &mut TestAppContext) {
    startup(cx, true, |r| {
        settled(r, 1285.6, true, false, false);
        settled(r, 2048., true, true, true);
        settled(r, 1285.6, true, false, true);
        assert_eq!(r.panel_widths(), (243., 345.));
    });
}

#[gpui::test]
fn placement_saved_reference_applies_only_after_zoom(cx: &mut TestAppContext) {
    startup(cx, true, |r| {
        r.layout.panel_viewport_width_px = Some(1024.);
        settled(r, 1285.6, true, false, false);
        assert_eq!(r.panel_widths(), (387., 550.));
        settled(r, 2048., true, true, true);
        assert_eq!(r.panel_widths(), (774., 1100.));
    });
}

#[gpui::test]
fn placement_minimized_start_ignores_even_a_full_size_report(cx: &mut TestAppContext) {
    startup(cx, true, |r| {
        settled(r, 1285.6, false, false, true);
        assert_eq!(r.layout.panel_viewport_width_px, None);
        settled(r, 2048., true, true, true);
        assert_eq!(r.panel_widths(), (387., 550.));
    });
}

#[gpui::test]
fn placement_refused_zoom_uses_visible_window_after_dispatch(cx: &mut TestAppContext) {
    startup(cx, true, |r| {
        settled(r, 1285.6, true, false, false);
        settled(r, 1280., true, false, true);
        assert_eq!(r.layout.panel_viewport_width_px, Some(1280.));
        settled(r, 1600., true, false, true);
        assert_eq!(r.panel_widths(), (484., 688.));
    });
}
