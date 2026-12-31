//! Границы настоящего списка PROJECTS при узкой ширине и overlay-полосе.

use gpui::prelude::*;
use gpui::{
    Context, IntoElement, Render, TestAppContext, VisualTestContext, Window, div, point, px,
};
use kamin_model::SessionsSnapshot;

struct Projects {
    width: f32,
    snapshot: SessionsSnapshot,
    scroll: gpui::ScrollHandle,
    tx: smol::channel::Sender<crate::host_link::ShellEvent>,
}

impl Render for Projects {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::ui::focus_ring::begin_frame(window, cx);
        let sidebar = crate::ui::sessions_list::sessions_sidebar(
            Some(&self.snapshot),
            &std::collections::HashSet::from(["fixture".into()]),
            None,
            crate::ui::sessions_list::ListView {
                message: None,
                scroll: &self.scroll,
                width: self.width,
                height: 280.,
            },
            &self.tx,
            kamin_theme::ThemeKind::Dark.palette(),
        );
        div()
            .relative()
            .w(px(self.width))
            .h(px(280.))
            .child(crate::probe::registry::probe_area("sidebar"))
            .child(crate::ui::webview_body::gap_wrap(sidebar))
    }
}

fn snapshot(overflow: bool) -> SessionsSnapshot {
    let sessions: Vec<_> = (0..if overflow { 30 } else { 3 })
        .map(|i| serde_json::json!({
            "id": match i { 0 => "plain".to_string(), 1 => "selected".into(), 2 => "pinned".into(), _ => format!("extra-{i}") },
            "projectId": "fixture", "name": "A very long session name that must end with an ellipsis before its time",
            "open": true, "pinned": i == 2, "lastOpened": 0, "createdAt": i
        }))
        .collect();
    serde_json::from_value(serde_json::json!({
        "projects": [{"id": "fixture", "folderPath": "C:/Long project folder name that also needs ellipsis", "createdAt": 0}],
        "sessions": sessions, "activeSessionId": "selected"
    })).unwrap()
}

fn draw(cx: &mut VisualTestContext) {
    for _ in 0..3 {
        cx.update(|window, cx| window.draw(cx).clear(cx));
    }
}

fn bounds(cx: &mut VisualTestContext, id: &'static str) -> gpui::Bounds<gpui::Pixels> {
    cx.debug_bounds(id)
        .unwrap_or_else(|| panic!("missing {id}"))
}

fn check_columns(cx: &mut VisualTestContext, width: f32, hover_row: bool) {
    let count = bounds(cx, "project-count:fixture");
    let pin = bounds(cx, "session-pin:pinned");
    let plain = bounds(
        cx,
        if hover_row {
            "session-pin:plain"
        } else {
            "session-time:plain"
        },
    );
    let selected = bounds(cx, "session-time:selected");
    let right = f32::from(count.right());
    assert!(
        (right - f32::from(pin.right())).abs() < 0.5,
        "count/pin right edges: {count:?} {pin:?}"
    );
    assert!(
        (right - f32::from(plain.right())).abs() < 0.5,
        "count/plain right edges: {count:?} {plain:?}"
    );
    assert!(
        (right - f32::from(selected.right())).abs() < 0.5,
        "count/selected right edges"
    );
    assert!(
        width - right >= 24.,
        "shared scrollbar gutter: width={width}, content right={right}"
    );
    let label = bounds(cx, "session-label:plain");
    let time = bounds(cx, "session-time:plain");
    assert!(
        label.right() + px(7.5) <= time.left(),
        "label must not overlap time"
    );
    let project_label = bounds(cx, "project-label:fixture");
    for id in [
        "session-label:plain",
        "session-label:selected",
        "session-label:pinned",
    ] {
        let chat = bounds(cx, id);
        assert!(
            chat.left() >= project_label.left() + px(kamin_metrics::SPACE_2),
            "a child must read as a child: {project_label:?} {chat:?}"
        );
        assert!(
            chat.size.width >= px(kamin_metrics::SIDEBAR_FONT_SIZE * 2.0),
            "a name needs room even beside a pin: {chat:?} at {width}"
        );
    }
    assert!(
        project_label.right() + px(4.) <= count.left(),
        "project label must not overlap count: {project_label:?} {count:?}"
    );
}

#[gpui::test]
fn projects_share_a_stable_trailing_column_with_or_without_scrollbar(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    for width in [kamin_metrics::SIDEBAR_MIN_WIDTH, 240., 320., 440.] {
        for overflow in [false, true] {
            let (tx, _rx) = smol::channel::unbounded();
            let (_, cx) = cx.add_window_view(|_, _| Projects {
                width,
                snapshot: snapshot(overflow),
                scroll: gpui::ScrollHandle::new(),
                tx,
            });
            draw(cx);
            check_columns(cx, width, false);
            let row = bounds(cx, "session-row:plain");
            cx.simulate_mouse_move(row.center(), None, Default::default());
            draw(cx);
            check_columns(cx, width, true);
            // Наведение на полосу не должно менять ширину или правый отступ строк.
            cx.simulate_mouse_move(
                point(px(width - 6.), row.center().y),
                None,
                Default::default(),
            );
            draw(cx);
            check_columns(cx, width, false);
        }
    }
}

#[gpui::test]
fn enter_and_space_open_the_focused_chat_row(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| Projects {
        width: 320.,
        snapshot: snapshot(false),
        scroll: gpui::ScrollHandle::new(),
        tx,
    });
    draw(cx);
    for _ in 0..8 {
        if crate::ui::focus_ring::focused_id().as_deref() == Some("srow:plain") {
            break;
        }
        cx.update(|window, cx| window.focus_next(cx));
        draw(cx);
    }
    for key in ["enter", "space"] {
        cx.simulate_keystrokes(key);
        let opened = std::iter::from_fn(|| rx.try_recv().ok()).any(|event| {
            matches!(event, crate::host_link::ShellEvent::ActivateSession(id) if id == "plain")
        });
        assert!(opened, "{key} opens the row that shows the ring");
    }
}

#[gpui::test]
fn sidebar_shortcuts_and_fold_buttons_take_keyboard_focus(cx: &mut TestAppContext) {
    use crate::host_link::ShellEvent;
    use crate::ui::focus_ring;
    let _scope = focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| Projects {
        width: kamin_metrics::SIDEBAR_MIN_WIDTH,
        snapshot: snapshot(false),
        scroll: gpui::ScrollHandle::new(),
        tx,
    });
    draw(cx);
    for id in ["chat-action:New session (folder…)", "project:fixture"] {
        cx.update(|window, cx| {
            focus_ring::focus_id(id, window, cx);
        });
        draw(cx);
        assert_eq!(focus_ring::focused_id().as_deref(), Some(id));
        for key in ["enter", "space", "shift-space"] {
            cx.simulate_keystrokes(key);
            let actions = std::iter::from_fn(|| rx.try_recv().ok())
                .filter_map(|event| match event {
                    ShellEvent::NewSessionInFolderPrompt => {
                        Some("chat-action:New session (folder…)")
                    }
                    ShellEvent::ToggleProjectCollapse(key) if key == "fixture" => {
                        Some("project:fixture")
                    }
                    ShellEvent::ActivateSession(_) => panic!("a nested row received the key"),
                    _ => None,
                })
                .collect::<Vec<_>>();
            if key == "shift-space" {
                assert!(actions.is_empty());
            } else {
                assert_eq!(actions, [id], "{key}");
            }
        }
    }
}
