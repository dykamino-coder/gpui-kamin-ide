//! Retry из ошибки шторки переключения чата. Шторку снимает только протокол
//! bridgeShowing false→true активной сессии (`events/sessions.rs`), поэтому
//! повтор обязан вызвать его заново, а не ждать тот же ответ ещё раз.
//!
//! Повторный выбор уже активной сессии хост считал no-op: ни события
//! владельцу, ни снапшота — и «This chat didn't open» возвращалась без конца
//! над живой сессией (живой случай 18.12, 1.0.182). Теперь повтор просит хост
//! объявить активную сессию заново (`again`); второй повтор подряд ещё и
//! перезагружает страницу чата: страница, переставшая сообщать, что показывает,
//! иначе так и не ответит.

use super::model::RootView;
use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use gpui::Context;

/// Сколько срок шторки ждёт, пока переключение не принято (нет false), и
/// сколько — когда принято и страница чата его догоняет: медленная страница
/// показывает прогресс, а не ошибку.
pub(crate) const COVER_TIMEOUT_MS: u128 = 2500;
pub(crate) const COVER_ACCEPTED_TIMEOUT_MS: u128 = 15_000;

impl RootView {
    /// Срок шторки для текущего этапа переключения.
    pub(crate) fn cover_timeout_ms(&self) -> u128 {
        if self.cover_expect_fresh {
            COVER_TIMEOUT_MS
        } else {
            COVER_ACCEPTED_TIMEOUT_MS
        }
    }

    /// Новое переключение: свой грейс и свой счёт повторов.
    pub(crate) fn reset_cover_retry(&mut self) {
        self.cover_skip_grace = false;
        self.cover_retries = 0;
    }

    pub(crate) fn retry_chat_switch(&mut self, cx: &mut Context<Self>) {
        let Some(target) = self.cover_target.clone() else {
            return;
        };
        let active = self
            .sessions
            .as_ref()
            .and_then(|s| s.active_session_id.as_deref())
            == Some(target.as_str());
        self.cover_retries = self.cover_retries.saturating_add(1);
        self.chat_cover = Some((std::time::Instant::now(), None));
        self.cover_expect_fresh = true;
        // Ошибка сменяется шторкой сразу: грейс открыл бы прежний кадр.
        self.cover_skip_grace = true;
        self.pending_view_resolve = true;
        if active && self.cover_retries > 1 {
            self.apply(
                ShellEvent::Term(TermEvent::RetryView(
                    crate::host::webview_documents::CHAT_VIEW_ID.to_string(),
                )),
                cx,
            );
        }
        self.schedule_loader_tick(cx);
        let generation = self.session_select.begin(&target);
        crate::host::session_select::select(generation, target, active);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{AppContext as _, Entity, IntoElement, Render, TestAppContext};

    struct Fixture(Entity<RootView>);
    impl Render for Fixture {
        fn render(&mut self, _: &mut gpui::Window, _: &mut Context<Self>) -> impl IntoElement {
            gpui::div()
        }
    }

    /// A host snapshot with `active` selected and its `bridgeShowing`.
    fn snapshot(active: &str, showing: bool) -> ShellEvent {
        let session = |id: &str| {
            let mut metadata = serde_json::json!({});
            if id == active {
                metadata["bridgeShowing"] = serde_json::json!(showing);
            }
            serde_json::json!({"id": id, "name": id, "projectId": "p", "lastOpened": 0,
                "createdAt": 0, "open": true, "metadata": metadata})
        };
        ShellEvent::Sessions(serde_json::json!({
            "projects": [{"id": "p", "folderPath": null, "createdAt": 0}],
            "sessions": [session("chat-a"), session("chat-b")],
            "activeSessionId": active,
        }))
    }

    fn revealed(root: &RootView) -> bool {
        root.chat_cover
            .is_some_and(|(_, cleared)| cleared.is_some())
    }

    // One unanswered switch must not poison the next ones: B is taken but its
    // chat never shows it (no true), then A is taken and shown.
    #[gpui::test]
    fn a_switch_that_times_out_does_not_poison_the_next(cx: &mut TestAppContext) {
        let (tx, _rx) = smol::channel::unbounded();
        let (fixture, visual) =
            cx.add_window_view(|_, cx| Fixture(cx.new(|cx| RootView::initial_state(tx, cx))));
        visual.update(|_, cx| {
            let root = fixture.read(cx).0.clone();
            root.update(cx, |root, cx| {
                root.apply(snapshot("chat-a", true), cx);
                root.apply(ShellEvent::ActivateSession("chat-b".into()), cx);
                root.apply(snapshot("chat-b", false), cx);
                assert!(!root.cover_expect_fresh, "B's switch is taken");
                assert_eq!(root.cover_timeout_ms(), COVER_ACCEPTED_TIMEOUT_MS);
                let expired = std::time::Instant::now() - std::time::Duration::from_secs(16);
                root.chat_cover = Some((expired, None));
                root.apply(ShellEvent::ActivateSession("chat-a".into()), cx);
                assert!(
                    root.cover_expect_fresh,
                    "a new switch waits for its own false"
                );
                assert_eq!(root.cover_timeout_ms(), COVER_TIMEOUT_MS);
                root.apply(snapshot("chat-a", true), cx);
                assert!(!revealed(root), "a true left from before is not A's answer");
                root.apply(snapshot("chat-a", false), cx);
                root.apply(snapshot("chat-a", true), cx);
                assert!(revealed(root), "A recovers on its own false then true");
            });
        });
    }

    // Retry of a switch the host already took asks for the answer again, and a
    // second Retry also reloads the chat page; a new switch starts over.
    #[gpui::test]
    fn retry_asks_again_then_reloads_and_a_new_switch_resets(cx: &mut TestAppContext) {
        let (tx, _rx) = smol::channel::unbounded();
        let (fixture, visual) =
            cx.add_window_view(|_, cx| Fixture(cx.new(|cx| RootView::initial_state(tx, cx))));
        visual.update(|_, cx| {
            let root = fixture.read(cx).0.clone();
            root.update(cx, |root, cx| {
                root.apply(snapshot("chat-b", true), cx);
                root.apply(ShellEvent::ActivateSession("chat-a".into()), cx);
                root.apply(snapshot("chat-a", true), cx);
                root.apply(ShellEvent::RetryChatSwitch, cx);
                assert_eq!(root.cover_retries, 1);
                assert!(root.cover_expect_fresh && root.cover_skip_grace);
                assert!(root.chat_cover.is_some_and(|(_, c)| c.is_none()));
                root.apply(ShellEvent::RetryChatSwitch, cx);
                assert_eq!(root.cover_retries, 2);
                root.apply(snapshot("chat-a", false), cx);
                root.apply(snapshot("chat-a", true), cx);
                assert!(revealed(root));
                root.apply(ShellEvent::ActivateSession("chat-b".into()), cx);
                assert_eq!(root.cover_retries, 0);
                assert!(!root.cover_skip_grace);
            });
        });
    }
}
