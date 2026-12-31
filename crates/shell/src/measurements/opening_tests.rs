//! One timing belongs to exactly one opening, even before the next draw.

use super::*;
use crate::activity::PanelSlot;
use crate::events::{EdEvent, ShellEvent};
use crate::root::RootView;
use crate::ui::context_menu::SessionMenuData;
use crate::ui::web_menu::WebMenuState;
use gpui::prelude::*;

fn pending(kind: Action) -> Option<u64> {
    LOCAL.with_borrow(|s| s.as_ref()?.series.marker(kind.sheet()?))
}

fn ready(root: &mut RootView, cx: &mut gpui::Context<RootView>) {
    root.apply(open(Action::SessionMenu, "a"), cx);
    assert!(root.session_menu.is_none());
    assert_eq!(pending(Action::SessionMenu), None, "not loaded yet");
    let chat = |id: &str| {
        serde_json::json!({
            "id": id, "projectId": "p", "name": id, "open": true, "createdAt": 1, "lastOpened": 1
        })
    };
    root.apply(
        ShellEvent::Sessions(serde_json::json!({
            "projects": [], "sessions": [chat("a"), chat("b")], "activeSessionId": null
        })),
        cx,
    );
}

fn open(kind: Action, id: &str) -> ShellEvent {
    match kind {
        Action::Tools => {
            let slot = if id == "a" {
                PanelSlot::Main
            } else {
                PanelSlot::RightTop
            };
            ShellEvent::OpenToolPicker(slot, 2., 3., false)
        }
        Action::SessionMenu => ShellEvent::OpenSessionMenu(
            SessionMenuData {
                id: id.into(),
                name: id.into(),
                pinned: false,
                open: true,
                color: None,
            },
            2.,
            3.,
        ),
        Action::FileMenu => ShellEvent::Ed(EdEvent::OpenFileMenu(id.into(), false, 2., 3.)),
        Action::ToolMenu => ShellEvent::OpenToolTabMenu(PanelSlot::Main, id.into(), 2., 3.),
        Action::PageMenu => ShellEvent::WebMenu(Some(WebMenuState {
            view: id.into(),
            items: vec![Some((1, "Copy".into(), true))],
            x: 2.,
            y: 3.,
        })),
        _ => unreachable!(),
    }
}

#[gpui::test]
fn no_frame_between_replacement_or_dismissal_and_a_late_submission(cx: &mut gpui::TestAppContext) {
    cx.update(crate::startup::configure);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    install();
    root.update(cx, |root, cx| {
        ready(root, cx);
        for (kind, close) in [
            (Action::SessionMenu, ShellEvent::CloseSessionMenu),
            (Action::FileMenu, ShellEvent::Ed(EdEvent::CloseFileMenu)),
            (Action::ToolMenu, ShellEvent::CloseToolTabMenu),
            (Action::Tools, ShellEvent::CloseToolPicker),
            (Action::PageMenu, ShellEvent::WebMenu(None)),
        ] {
            root.apply(open(kind, "a"), cx);
            let a = pending(kind).unwrap_or_else(|| panic!("initial opening {kind:?}"));
            root.apply(open(kind, "b"), cx);
            assert_eq!(pending(kind), None, "{kind:?} replaced at the same point");
            submitted(Queued(a));
            root.apply(close, cx);
            root.apply(open(kind, "a"), cx);
            let next = pending(kind).expect("fresh opening");
            assert_ne!(a, next);
            if kind == Action::PageMenu {
                root.apply(ShellEvent::WebMenu(None), cx);
            } else {
                assert!(root.press_outside(9000., 9000.));
                root.forget_press();
            }
            assert_eq!(pending(kind), None, "{kind:?} dismissed");
            submitted(Queued(next));
        }
    });
    assert!(report().unwrap().readings.is_empty());
    LOCAL.take();
}

struct Shell(gpui::Entity<RootView>);

impl gpui::Render for Shell {
    fn render(
        &mut self,
        _: &mut gpui::Window,
        cx: &mut gpui::Context<Self>,
    ) -> impl gpui::IntoElement {
        self.0.update(cx, |root, cx| {
            let content = gpui::div()
                .size_full()
                .track_focus(&root.focus_handle)
                .key_context(root.keys_go_to());
            root.bind_actions(content, cx)
        })
    }
}

#[gpui::test]
fn escape_stops_the_series_before_a_late_frame(cx: &mut gpui::TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, _rx) = smol::channel::unbounded();
    install();
    let (view, visual) = cx.add_window_view(|window, cx| {
        let root = cx.new(|cx| RootView::initial_state(tx, cx));
        window.focus(&root.read(cx).focus_handle.clone(), cx);
        Shell(root)
    });
    let root = view.read_with(visual, |shell, _| shell.0.clone());
    root.update(visual, |root, cx| {
        ready(root, cx);
        root.apply(open(Action::SessionMenu, "a"), cx);
    });
    visual.update(|window, cx| window.draw(cx).clear(cx));
    let tag = pending(Action::SessionMenu).unwrap();
    visual.dispatch_action(crate::actions::CloseOverlay);
    visual.run_until_parked();
    assert!(!root.read_with(visual, |root, _| root.session_menu.is_some()));
    assert_eq!(pending(Action::SessionMenu), None);
    submitted(Queued(tag));
    assert!(report().unwrap().readings.is_empty());
    LOCAL.take();
}

#[test]
fn the_first_success_after_restore_is_too_late_even_before_the_visibility_callback() {
    for first in [false, true] {
        install();
        let tag = tools();
        LOCAL.with_borrow_mut(|slot| {
            let s = slot.as_mut().unwrap();
            if first {
                assert!(s.series.submitted(tag, || Some(0.25), Instant::now));
            }
            // The Windows test exercises WM_SIZE. Simulate the same old interval
            // here without a window handle or a deferred visibility callback.
            s.interval = s.interval.wrapping_sub(1);
        });
        submitted(Queued(tag));
        assert_eq!(pending(Action::Tools), None);
        let data = report().unwrap();
        assert_eq!(data.readings.len(), usize::from(first));
        if first {
            assert_eq!(data.readings[0].count, 1);
            assert_eq!(data.readings[0].gap, None);
        }
        LOCAL.take();
    }
}
