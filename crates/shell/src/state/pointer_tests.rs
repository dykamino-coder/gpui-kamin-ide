//! What the mouse leaves behind: a tooltip that rests, a click on a busy window.
use super::tree_command_tests::{Panel, fixture};
use crate::activity::PanelSlot;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use crate::ui::focus_ring;
use gpui::{MouseButton, TestAppContext, VisualTestContext, point, px};

#[gpui::test]
fn a_tooltip_that_reports_itself_again_asks_for_no_frame(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, _, cx) = fixture(cx);
    let report = |cx: &mut VisualTestContext, text: Option<&str>| {
        root.update(cx, |view, cx| {
            let event = text.map_or(ShellEvent::TooltipHide, |t| {
                ShellEvent::TooltipShow(t.into(), crate::ui::tooltip::Spot::pointer(20., 10.))
            });
            view.apply(event, cx)
        })
    };
    let pos = point(px(20.), px(10.));
    cx.simulate_mouse_move(pos, None, Default::default());
    assert!(report(cx, Some("one")));
    assert!(!report(cx, Some("one")));
    assert!(report(cx, Some("two")));
    assert!(report(cx, None));
    assert!(!report(cx, None));
    cx.simulate_click(pos, Default::default());
    assert!(!report(cx, Some("one")));
    cx.simulate_mouse_move(point(px(30.), px(10.)), None, Default::default());
    assert!(report(cx, Some("one")));
}

/// No frame is drawn only to tell the window what the next one has to show.
#[gpui::test]
fn the_window_has_the_tooltip_as_soon_as_gpui_builds_it(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, _, cx) = fixture(cx);
    let build = crate::ui::tooltip::tooltip("Refresh");
    cx.update(|window, cx| {
        let (tx, _rx) = smol::channel::unbounded();
        let whole = window.replace_root(cx, |_, cx| RootView::initial_state(tx, cx));
        let mut built = |blocked| {
            whole.update(cx, |view, _| {
                view.tooltip_live = None;
                view.popovers.tooltip_blocked_at = blocked;
            });
            let _ = build(window, cx);
            let shown = whole.read(cx).tooltip_live.as_ref();
            shown.map(|(text, _)| text.to_string())
        };
        assert_eq!(built(None).as_deref(), Some("Refresh"));
        assert_eq!(built(Some((0., 0.))), None, "a press keeps it away");
        window.replace_root(cx, |_, _| Panel(root));
    });
}

/// The button is released before the window has read the press.
#[gpui::test]
fn a_release_never_overtakes_its_press(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, rx, cx) = fixture(cx);
    while rx.try_recv().is_ok() {}
    let presses = [
        ShellEvent::ToolPress(PanelSlot::Sidebar, "projects".into(), 20., 10.),
        ShellEvent::Ed(EdEvent::TabPress(0, 20., 10.)),
        ShellEvent::ChipPress("a".into(), 20., 10.),
    ];
    let mut opened = false;
    for press in presses {
        let tx = root.read_with(cx, |view, _| view.tx.clone());
        tx.try_send(press).unwrap();
        cx.simulate_mouse_up(
            point(px(20.), px(10.)),
            MouseButton::Left,
            Default::default(),
        );
        let events: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
        opened |= events
            .iter()
            .any(|event| matches!(event, ShellEvent::ActivityClicked("projects")));
        root.update(cx, |view, cx| {
            for event in events {
                view.apply(event, cx);
            }
            assert!(!view.pressed());
        });
    }
    // The click on the tool went on to open it.
    assert!(opened);
}

/// The window sees the next move before the events of the press are handled.
#[gpui::test]
fn a_move_after_the_button_is_up_makes_no_drag_of_a_click(cx: &mut TestAppContext) {
    let _scope = focus_ring::test_scope::isolate(cx);
    let (root, _rx, cx) = fixture(cx);
    let started = |cx: &mut VisualTestContext| {
        root.read_with(cx, |view, _| {
            let chip = view.chip_drag.as_ref().unwrap().started;
            let tab = view.ed.tab_drag.as_ref().unwrap().started;
            [chip, tab, view.tool_drag.as_ref().unwrap().started]
        })
    };
    root.update(cx, |view, cx| {
        view.session_select.store.waiting = false;
        view.apply(ShellEvent::ChipPress("a".into(), 20., 10.), cx);
        view.apply(ShellEvent::Ed(EdEvent::TabPress(0, 20., 10.)), cx);
        let tool = ShellEvent::ToolPress(PanelSlot::Sidebar, "projects".into(), 20., 10.);
        view.apply(tool, cx);
    });
    let far = point(px(300.), px(10.));
    cx.simulate_mouse_move(far, None, Default::default());
    assert_eq!(started(cx), [false; 3]);
    cx.simulate_mouse_move(far, MouseButton::Left, Default::default());
    assert_eq!(started(cx), [true; 3]);
}
