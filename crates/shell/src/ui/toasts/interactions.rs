//! Реальные события карточки: hover, фокус дочерних кнопок и клавиатурное раскрытие.

use super::*;
use crate::ui::focus_ring;
use gpui::{Context, Render, TestAppContext, VisualTestContext, Window, point};
use std::time::Duration;

struct Fixture {
    timer: Arc<ToastTimer>,
    tx: Sender<ShellEvent>,
}

impl Render for Fixture {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        focus_ring::begin_frame(window, cx);
        let item = Toast {
            id: "interaction".into(),
            severity: "info".into(),
            title: Some("Build".into()),
            message: "Completed".into(),
            actions: vec!["Open".into()],
            sticky: false,
            duration_ms: Some(100),
        };
        div()
            .w(px(500.))
            .h(px(400.))
            .key_context("Root")
            .on_action(|_: &crate::actions::PressEnter, _, _| {
                panic!("focused toast action must consume Enter before Root");
            })
            .child(card::toast_card(
                &item,
                Some(&self.timer),
                &self.tx,
                kamin_theme::ThemeKind::Dark.palette(),
            ))
    }
}

fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

#[gpui::test]
fn toast_card_hover_and_child_focus_pause_the_actual_timer(cx: &mut TestAppContext) {
    let _guard = focus_ring::TEST_SERIAL
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    focus_ring::reset_for_tests();
    cx.update(crate::startup::configure);
    let timer = Arc::new(ToastTimer::new(false, "info", 100));
    let (tx, rx) = smol::channel::unbounded();
    let (_, cx) = cx.add_window_view(|_, _| Fixture {
        timer: timer.clone(),
        tx,
    });
    draw(cx);
    cx.update(|window, cx| window.simulate_mouse_move(point(px(25.), px(25.)), cx));
    std::thread::sleep(Duration::from_millis(160));
    assert!(!timer.expired(), "actual card hover must pause the timer");
    cx.update(|window, cx| window.simulate_mouse_move(point(px(450.), px(350.)), cx));
    assert!(!timer.expired(), "leaving the card restores grace");
    cx.update(|window, cx| {
        assert!(focus_ring::focus_id(
            "toast-act-interaction-Details",
            window,
            cx
        ));
    });
    draw(cx);
    std::thread::sleep(Duration::from_millis(2100));
    assert!(
        !timer.expired(),
        "focus inside the card pauses beyond the leave grace"
    );
    cx.update(|window, cx| {
        window.dispatch_keystroke(gpui::Keystroke::parse("enter").unwrap(), cx);
    });
    assert!(matches!(rx.try_recv(), Ok(ShellEvent::ShowToastDetails(id)) if id == "interaction"));
    cx.update(|window, cx| {
        assert!(focus_ring::focus_id("toast-x-interaction", window, cx));
    });
    draw(cx);
    cx.update(|window, cx| {
        window.dispatch_keystroke(gpui::Keystroke::parse("space").unwrap(), cx);
    });
    assert!(matches!(rx.try_recv(), Ok(ShellEvent::DismissToast(id)) if id == "interaction"));
    cx.update(|window, cx| window.blur(cx));
    draw(cx);
    assert!(
        !timer.expired(),
        "blur restores grace rather than expiring immediately"
    );
}
