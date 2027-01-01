//! Регрессия обрезанных слоёв: реальные размеры GPUI, не только арифметика.
use gpui::{TestAppContext, VisualTestContext};

pub(crate) fn assert_bounds(
    visual: &mut VisualTestContext,
    selector: &'static str,
    viewport: [f32; 2],
) {
    let bounds = visual
        .debug_bounds(selector)
        .expect("popup must be rendered");
    let origin = [f32::from(bounds.origin.x), f32::from(bounds.origin.y)];
    let size = [f32::from(bounds.size.width), f32::from(bounds.size.height)];
    for axis in 0..2 {
        assert!(origin[axis] >= -0.1, "{selector}: {bounds:?}");
        assert!(size[axis] > 0.0, "{selector}: empty {bounds:?}");
        assert!(
            origin[axis] + size[axis] <= viewport[axis] + 0.1,
            "{selector}: {bounds:?} outside {viewport:?}"
        );
    }
}

#[gpui::test]
fn every_menu_fits_short_and_narrow_windows(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    for kind in 0..14 {
        let (tx, _) = smol::channel::unbounded();
        let (_, mut visual) = cx.add_window_view(|_, _| super::popup_fixture::Fixture { kind, tx });
        for [w, h] in [[640., 120.], [120., 640.], [120., 120.]] {
            visual.simulate_resize(gpui::size(gpui::px(w), gpui::px(h)));
            // Второй кадр использует измеренные якоря первого.
            for _ in 0..2 {
                visual.update(|window, cx| window.draw(cx).clear(cx));
                assert_bounds(&mut visual, "shell-popup", [w, h]);
                if kind == 5 {
                    assert_bounds(&mut visual, "file-menu-root", [w, h]);
                }
            }
        }
    }
}

#[gpui::test]
fn constrained_popup_can_scroll_to_and_activate_the_last_item(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    use gpui::{Modifiers, ScrollDelta, ScrollEvent, TouchPhase, point, px, size};
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, visual) = cx.add_window_view(|_, _| super::popup_fixture::Fixture { kind: 4, tx });
    visual.simulate_resize(size(px(640.), px(120.)));
    visual.update(|window, cx| window.draw(cx).clear(cx));
    let popup = visual.debug_bounds("shell-popup").unwrap();
    let last_before = visual.debug_bounds("web-ctx-29").unwrap();
    assert!(last_before.origin.y > popup.bottom());
    visual.simulate_event(ScrollEvent {
        position: popup.center(),
        delta: ScrollDelta::Pixels(point(px(0.), px(-10000.))),
        modifiers: Modifiers::default(),
        touch_phase: TouchPhase::Moved,
        source: gpui::ScrollSource::Pointer,
    });
    visual.update(|window, cx| window.draw(cx).clear(cx));
    let last = visual.debug_bounds("web-ctx-29").unwrap();
    assert!(last.origin.y >= popup.origin.y && last.bottom() <= popup.bottom());
    visual.simulate_click(last.center(), Modifiers::default());
    assert!(
        matches!(rx.try_recv(), Ok(crate::host_link::ShellEvent::WebMenuCmd(view, 29)) if view == "test")
    );
}
