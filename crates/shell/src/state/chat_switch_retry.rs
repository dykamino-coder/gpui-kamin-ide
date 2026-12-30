//! Retry asks the host for a fresh switch, even for the active session.
//! Snapshots mark acceptance. The current page or a settled host query
//! confirms that the requested chat is on screen.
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
use std::time::Duration;

/// Сколько срок шторки ждёт, пока переключение не принято (нет false), и
/// сколько — когда принято и страница чата его догоняет: медленная страница
/// показывает прогресс, а не ошибку.
const TIMEOUT: Duration = Duration::from_millis(2500);
const ACCEPTED_TIMEOUT: Duration = Duration::from_secs(15);

/// Стенд (только debug): `KAMIN_DEBUG_DROP_SWITCH_SIGNAL=<n>` глотает
/// подтверждение чата (bridgeShowing true) в n следующих переключениях или
/// повторах, чтобы карточку ошибки и Retry можно было проверить вживую.
/// Переключение начинается с false; повторы false внутри него не считаются.
#[derive(Debug, Default)]
struct DropSignal {
    left: u32,
    last: Option<bool>,
    dropping: bool,
}

impl DropSignal {
    fn pass(&mut self, showing: bool) -> Option<bool> {
        if !showing && self.last != Some(false) {
            self.dropping = self.left > 0;
            self.left = self.left.saturating_sub(1);
        }
        self.last = Some(showing);
        (!(showing && self.dropping)).then_some(showing)
    }
}

/// bridgeShowing после стендового хука; в release — без изменений.
pub(crate) fn switch_signal(showing: bool) -> Option<bool> {
    if !cfg!(debug_assertions) {
        return Some(showing);
    }
    static HOOK: std::sync::Mutex<Option<DropSignal>> = std::sync::Mutex::new(None);
    let mut hook = HOOK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    hook.get_or_insert_with(|| DropSignal {
        left: crate::environment::var("KAMIN_DEBUG_DROP_SWITCH_SIGNAL")
            .ok()
            .and_then(|n| n.parse().ok())
            .unwrap_or(0),
        ..DropSignal::default()
    })
    .pass(showing)
}

impl RootView {
    /// Срок шторки для текущего этапа переключения.
    pub(super) fn cover_timeout(&self) -> Duration {
        if self.cover_expect_fresh {
            TIMEOUT
        } else {
            ACCEPTED_TIMEOUT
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
                assert_eq!(root.cover_timeout(), ACCEPTED_TIMEOUT);
                let expired = std::time::Instant::now() - std::time::Duration::from_secs(16);
                root.chat_cover = Some((expired, None));
                root.apply(ShellEvent::ActivateSession("chat-a".into()), cx);
                assert!(
                    root.cover_expect_fresh,
                    "a new switch waits for its own false"
                );
                assert_eq!(root.cover_timeout(), TIMEOUT);
                root.apply(snapshot("chat-a", true), cx);
                assert!(!revealed(root), "a true left from before is not A's answer");
                root.apply(snapshot("chat-a", false), cx);
                root.apply(snapshot("chat-a", true), cx);
                assert!(
                    !revealed(root),
                    "an old false/true pair cannot reveal another A"
                );
            });
        });
    }

    #[gpui::test]
    fn choosing_the_chat_that_is_shown_waits_for_nothing(cx: &mut TestAppContext) {
        let (tx, _rx) = smol::channel::unbounded();
        let (fixture, visual) =
            cx.add_window_view(|_, cx| Fixture(cx.new(|cx| RootView::initial_state(tx, cx))));
        visual.update(|_, cx| {
            let root = fixture.read(cx).0.clone();
            root.update(cx, |root, cx| {
                root.apply(snapshot("chat-a", true), cx);
                root.apply(ShellEvent::ActivateSession("chat-a".into()), cx);
                assert!(!root.cover_expect_fresh);
                root.apply(ShellEvent::ActivateSession("chat-b".into()), cx);
                root.apply(ShellEvent::ActivateSession("chat-b".into()), cx);
                assert!(root.cover_expect_fresh, "the switch to B goes on");
            });
        });
    }

    // The stand hook drops the true of the next n switches: a repeated false
    // inside one switch does not start another, and a switch after n passes.
    #[test]
    fn the_stand_hook_drops_the_true_of_n_switches() {
        let mut hook = DropSignal {
            left: 2,
            ..DropSignal::default()
        };
        let seen: Vec<_> = [true, false, false, true, true, false, true, false, true]
            .into_iter()
            .map(|showing| hook.pass(showing))
            .collect();
        assert_eq!(
            seen,
            [
                Some(true),
                Some(false),
                Some(false),
                None,
                None,
                Some(false),
                None,
                Some(false),
                Some(true)
            ]
        );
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
                assert!(!revealed(root), "retry still needs its own receipt");
                root.apply(ShellEvent::ActivateSession("chat-b".into()), cx);
                assert_eq!(root.cover_retries, 0);
                assert!(!root.cover_skip_grace);
            });
        });
    }
}
