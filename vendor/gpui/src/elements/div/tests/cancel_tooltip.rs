//! KaminIDE patch: stale hover timers must not rebuild a window after input.

use super::*;

#[test]
fn pressing_or_scrolling_cancels_the_unseen_tooltip() {
    let position = point(px(10.), px(10.));
    for event in [
        MouseDownEvent {
            position,
            button: MouseButton::Left,
            ..Default::default()
        }
        .to_platform_input(),
        ScrollWheelEvent {
            position,
            ..Default::default()
        }
        .to_platform_input(),
    ] {
        let (mut app, handle, captured) = setup_tooltip_owner_test(None);
        let tooltip = captured.borrow().as_ref().unwrap().upgrade().unwrap();
        assert!(matches!(
            tooltip.borrow().as_ref(),
            Some(ActiveTooltip::WaitingForShow { .. })
        ));
        app.update_window(handle, |_, window, cx| {
            window.dispatch_event(event, cx);
        })
        .unwrap();
        assert!(tooltip.borrow().is_none());
        app.dispatcher.advance_clock(DEFAULT_TOOLTIP_SHOW_DELAY);
        app.run_until_parked();
        assert!(tooltip.borrow().is_none());
    }
}
