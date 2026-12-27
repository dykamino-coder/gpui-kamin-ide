//! Один one-shot тик на RootView для видимых лоадеров: retry, подпись и deadline
//! продолжаются без GPUI AnimationElement и не опрашиваются на частоте дисплея.

use super::model::RootView;
use gpui::Context;

impl RootView {
    pub(super) fn loader_slot_visible(&self, slot: crate::activity::PanelSlot) -> bool {
        if self.cz.customize_open {
            return false;
        }
        let sessions = self.sessions.as_ref();
        let open = sessions.is_some_and(|s| s.sessions.iter().any(|s| s.open));
        match slot.as_str() {
            "sidebar" => self.layout.sidebar_visible,
            "main" => {
                self.layout.main_visible && sessions.is_some_and(|s| s.active_session_id.is_some())
            }
            "mainBottom" => self.layout.main_visible && self.layout.main_bottom_visible && open,
            "centralBottom" => {
                self.layout.file_panel_visible && self.layout.file_panel_bottom_visible && open
            }
            "rightTop" => {
                self.layout.right_panel_visible && self.layout.right_panel_top_visible && open
            }
            "rightBottom" => {
                self.layout.right_panel_visible && self.layout.right_panel_bottom_visible && open
            }
            _ => false,
        }
    }

    pub(super) fn schedule_loader_tick(&mut self, cx: &mut Context<Self>) {
        if self.loader_tick.is_some() {
            return;
        }
        let timer = cx.background_executor().timer(super::loader_schedule::TICK);
        self.loader_tick = Some(cx.spawn(async move |view, cx| {
            timer.await;
            let _ = view.update(cx, |view, cx| {
                view.loader_tick = None;
                cx.notify();
            });
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{AppContext as _, Entity, IntoElement, Render, TestAppContext};

    struct Fixture(Entity<RootView>);

    fn ready(root: &mut RootView, cx: &mut Context<RootView>) {
        let empty = serde_json::json!({
            "projects": [], "sessions": [], "activeSessionId": null
        });
        root.apply(crate::host_link::ShellEvent::Sessions(empty), cx);
        assert!(!root.session_select.store.waiting);
    }
    impl Render for Fixture {
        fn render(&mut self, _: &mut gpui::Window, _: &mut Context<Self>) -> impl IntoElement {
            gpui::div()
        }
    }

    #[gpui::test]
    fn host_audit_switches_share_the_window_loader_tick(cx: &mut TestAppContext) {
        let (tx, _rx) = smol::channel::unbounded();
        let executor = cx.background_executor.clone();
        let (fixture, visual) =
            cx.add_window_view(|_, cx| Fixture(cx.new(|cx| RootView::initial_state(tx, cx))));
        visual.update(|_, cx| {
            let root = fixture.read(cx).0.clone();
            root.update(cx, |root, cx| {
                ready(root, cx);
                for i in 0..100 {
                    root.apply(
                        crate::host_link::ShellEvent::ActivateSession(format!("timer-{i}")),
                        cx,
                    );
                    assert!(
                        root.loader_tick.is_some(),
                        "every switch uses the window's pending tick"
                    );
                }
            });
        });
        executor.run_until_parked();
        executor.advance_clock(super::super::loader_schedule::TICK);
        executor.run_until_parked();
        visual.update(|_, cx| {
            let root = fixture.read(cx).0.clone();
            root.update(cx, |root, _| {
                assert!(root.loader_tick.is_none(), "one-shot clears after firing")
            });
        });
    }

    #[gpui::test]
    fn host_audit_h06_retry_reselects_the_chat_with_a_new_deadline(cx: &mut TestAppContext) {
        use crate::host_link::ShellEvent;
        let (tx, _rx) = smol::channel::unbounded();
        let (fixture, visual) =
            cx.add_window_view(|_, cx| Fixture(cx.new(|cx| RootView::initial_state(tx, cx))));
        visual.update(|_, cx| {
            let root = fixture.read(cx).0.clone();
            root.update(cx, |root, cx| {
                ready(root, cx);
                root.apply(ShellEvent::ActivateSession("retry-B".into()), cx);
                let expired = std::time::Instant::now() - std::time::Duration::from_secs(3);
                root.chat_cover = Some((expired, None));
                root.cover_expect_fresh = false;
                root.apply(ShellEvent::RetryChatSwitch, cx);
                let (started, cleared) = root.chat_cover.expect("retry keeps the cover");
                assert!(started > expired, "retry starts a new deadline");
                assert!(cleared.is_none());
                assert!(root.cover_expect_fresh, "only a fresh confirmation reveals");
                assert_eq!(root.cover_target.as_deref(), Some("retry-B"));
                // The error turns into the cover at once: a warm switch's grace
                // would show the chat's old frame under it.
                assert!(root.cover_skip_grace, "a retry has no grace");
                root.apply(ShellEvent::ActivateSession("next-C".into()), cx);
                assert!(!root.cover_skip_grace, "a new switch has its grace again");
            });
        });
    }

    #[gpui::test]
    fn host_audit_bound_recipient_survives_page_to_state_routing(cx: &mut TestAppContext) {
        use crate::host_link::ShellEvent;
        let (tx, _rx) = smol::channel::unbounded();
        let (fixture, visual) =
            cx.add_window_view(|_, cx| Fixture(cx.new(|cx| RootView::initial_state(tx, cx))));
        visual.update(|_, cx| {
            let root = fixture.read(cx).0.clone();
            root.update(cx, |root, cx| {
                ready(root, cx);
                for engine in ["claude", "codex", "antigravity"] {
                    let b = format!("{engine}-B");
                    let c = format!("{engine}-C");
                    root.chat_cover = Some((std::time::Instant::now(), None));
                    root.apply(ShellEvent::ActivateSession(b.clone()), cx);
                    root.apply(ShellEvent::ActivateSession(c.clone()), cx);
                    let event = |id: &str| {
                        crate::host::webview_documents::bound_event(
                            crate::host::webview_documents::CHAT_VIEW_ID,
                            &serde_json::json!({"channel": "chat:bound", "args": [id]}),
                        )
                        .expect("real Bridge message carries tab identity")
                    };
                    root.apply(event(&b), cx);
                    assert!(root.cover_expect_fresh, "late B cannot reveal C");
                    assert!(root.chat_cover.as_ref().unwrap().1.is_none());
                    root.apply(event(&c), cx);
                    assert!(!root.cover_expect_fresh);
                    assert!(root.chat_cover.as_ref().unwrap().1.is_some());
                }
            });
        });
    }
}
