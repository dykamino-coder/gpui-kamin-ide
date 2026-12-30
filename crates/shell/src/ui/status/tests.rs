//! Status actions use the same Tab order in the application and in Design.
//! The local queue observes requests without starting an installer.

use super::contrib::{ContribItem, contrib};
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::focus_ring::{begin_frame, debug_state, focused_id};
use crate::ui::status_update_pill::update_pill;
use gpui::{Context, Keystroke, Render, TestAppContext, VisualTestContext, prelude::*};

struct Bar {
    tx: smol::channel::Sender<ShellEvent>,
    busy: bool,
}

impl Render for Bar {
    fn render(&mut self, window: &mut gpui::Window, cx: &mut Context<Self>) -> impl IntoElement {
        begin_frame(window, cx);
        let p = kamin_theme::ThemeKind::Dark.palette();
        let make = |key, command| {
            let entry = ContribItem::from_value(&serde_json::json!({
                "id": key, "text": key, "command": command,
            }))
            .unwrap();
            contrib(&entry, p)
        };
        let download = self.busy.then_some((1, Some(3)));
        super::item::STATUS.around(
            gpui::div()
                .flex()
                .key_context("Root")
                .on_action(|_: &crate::actions::PressEnter, _, cx| cx.propagate())
                .child(make("note", None::<&str>))
                .child(update_pill("2", download, "1", &self.tx, p))
                .child(make("command", Some("test"))),
        )
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

#[gpui::test]
fn progress_and_passive_extension_text_are_not_actions(cx: &mut TestAppContext) {
    let _scope = crate::ui::focus_ring::test_scope::isolate(cx);
    cx.update(crate::startup::configure);
    let (tx, rx) = smol::channel::unbounded();
    let (view, cx) = cx.add_window_view(|_, _| Bar { tx, busy: false });
    for _ in 0..3 {
        draw(cx);
    }
    // Registry keys are sorted. Ask the window for the real focus order.
    assert_eq!(debug_state().2, ["sb:command", "update-pill"]);
    cx.update(|window, cx| window.focus_next(cx));
    draw(cx);
    assert_eq!(focused_id().as_deref(), Some("update-pill"));
    cx.update(|window, cx| window.dispatch_keystroke(Keystroke::parse("space").unwrap(), cx));
    draw(cx);
    assert!(matches!(
        rx.try_recv(),
        Ok(ShellEvent::Cz(CzEvent::StartUpdateInstall))
    ));
    view.update(cx, |bar, cx| {
        bar.busy = true;
        cx.notify();
    });
    draw(cx);
    // GPUI parks focus on a removed element until the next navigation.
    cx.update(|window, cx| window.focus_next(cx));
    draw(cx);
    assert_eq!(focused_id().as_deref(), Some("sb:command"));
    assert_eq!(debug_state().2, ["sb:command"]);
    assert!(rx.try_recv().is_err());
}
