//! Секция contributed-вебвью (`WebviewView` расширения) внутри панели:
//! создание вью, крышка-скелет, ошибка загрузки и повтор.

use super::loader_cover::{CoverFrame, cover_step};
use gpui::prelude::*;
use gpui::{AnyElement, Context, div, px};
use kamin_theme::Palette;

use crate::host_link;
use crate::root::{RootView, webview_body_dyn};

impl RootView {
    /// Contributed webview view section: the webview anchor (or a skeleton
    /// until the provider supplies html). No header: the title is on the tab.
    pub(crate) fn contributed_webview_section(
        &mut self,
        d: &crate::activity::DynView,
        p: &'static Palette,
        visible: bool,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let owner = crate::host::webview_owner::key(&d.id);
        if let Some(state) = crate::web::unavailable() {
            // No page can come up in this process. The card says why, and nothing
            // of a page that is still awaited lies over it.
            self.webview_cover.remove(&owner);
            crate::web::page_head::waits(&d.id, None);
            return div()
                .relative()
                .size_full()
                .when(d.own_head, |section| {
                    section
                        .overflow_hidden()
                        .rounded(px(kamin_metrics::panel_body_radius()))
                })
                .child(crate::ui::web_unavailable::card(state, &self.tx, p))
                .into_any_element();
        }
        let alive = crate::host::webview_documents::has_html(&d.id);
        // Оригинал (`ContributedContainerBody.tsx:25-28`): backoff
        // 350ms × 1.5 до 3s, до 45 попыток (~2 мин). Плоские 5s давали
        // «Connecting to session…» на полминуты — шесть пустых кругов.
        if !alive {
            self.view_resolve_start
                .entry(owner.clone())
                .or_insert_with(std::time::Instant::now);
            let tries = self.view_resolve_tries.get(&owner).copied().unwrap_or(0);
            if super::loader_schedule::should_retry(
                tries,
                self.view_resolve_at.get(&owner).map(|t| t.elapsed()),
            ) {
                self.view_resolve_at
                    .insert(owner.clone(), std::time::Instant::now());
                self.view_resolve_tries.insert(owner.clone(), tries + 1);
                host_link::resolve_webview(d.id.clone());
            }
        } else {
            self.view_resolve_tries.remove(&owner);
            self.view_resolve_start.remove(&owner);
        }
        // The wait of the panel is one: for its page, then for the first frame.
        // CEF may still be recovering at 20s (12s per attempt, two retries).
        // Do not charge the deadline of a previous document to its replacement.
        let (panel, waited) = if visible {
            let now = std::time::Instant::now();
            let phase = if alive {
                crate::web::panel_load(&d.id)
            } else {
                crate::web::PanelLoad::Loading
            };
            let cover = self.webview_cover.entry(owner.clone()).or_default();
            let panel = cover.frame(phase, now);
            crate::web::page_head::waits(&d.id, cover.waits_since());
            (panel, cover.waited(now))
        } else {
            self.webview_cover.remove(&owner);
            (CoverFrame::Hidden, std::time::Duration::ZERO)
        };
        // Состояние ожидания для скелета/ошибки: (сколько, попытка,
        // бюджет исчерпан). Пока вью жив — None, тело рисует вебвью.
        let load = if alive {
            None
        } else {
            let tries = self.view_resolve_tries.get(&owner).copied().unwrap_or(0);
            Some((waited, tries, tries >= 45))
        };
        // The choice of a chat (`cover_step`): the chat before stays for a short
        // wait. Срок по этапу (`chat_switch_retry.rs`): 2,5 с до принятия
        // переключения, дольше — пока страница догоняет принятое.
        let chat_cover = cover_step(
            self.chat_cover,
            self.cover_timeout(),
            if self.cover_skip_grace {
                std::time::Duration::ZERO
            } else {
                kamin_metrics::WAIT_QUIET
            },
        );
        let covers_chat = can_cover_chat(&d.id, alive, panel);
        let cover_hint = cover_failure_hint(self.cover_expect_fresh, self.cover_retries);
        #[cfg(debug_assertions)]
        let covers_chat = covers_chat || d.id == crate::native_acceptance::VIEW;
        let pending = load.is_some_and(|(_, _, exhausted)| !exhausted)
            || matches!(panel, CoverFrame::Quiet | CoverFrame::Shown)
            || covers_chat
                && matches!(self.chat_cover, Some((_, None)))
                && chat_cover != CoverFrame::Failed;
        if visible && pending {
            self.schedule_loader_tick(cx);
        }
        let covered = !alive || pending || panel == CoverFrame::Failed;
        div()
            // Such a page reaches the top corners of its panel as well.
            .when(d.own_head && covered, |section| {
                section
                    .overflow_hidden()
                    .rounded(px(kamin_metrics::panel_body_radius()))
            })
            .flex()
            .flex_col()
            .size_full()
            .min_h(px(0.))
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_h(px(0.))
                    .child(webview_body_dyn(
                        d.id.clone(),
                        alive,
                        alive,
                        ("Tool", crate::ui::panel_placeholder::SlotIcon::RightTop),
                        load,
                        &self.tx,
                        p,
                    ))
                    .when(panel == CoverFrame::Failed, |c| {
                        c.child(crate::ui::webview_skeleton::error_card(
                            "This panel didn't start",
                            "The page didn't become ready. Retry reloads this panel.",
                            host_link::ShellEvent::Term(crate::events::TermEvent::RetryView(
                                d.id.clone(),
                            )),
                            &self.tx,
                            p,
                        ))
                    })
                    .when(
                        alive && matches!(panel, CoverFrame::Quiet | CoverFrame::Shown),
                        |c| c.child(crate::ui::webview_skeleton::skeleton(&d.id, waited, 0, p)),
                    )
                    // Шторка переключения скрывает прежнее содержимое чата;
                    // по сроку без подтверждения — ошибка с повтором (H06).
                    .when(covers_chat, |c| match chat_cover {
                        CoverFrame::Hidden | CoverFrame::Quiet => c,
                        CoverFrame::Shown => c.child(
                            crate::ui::webview_body::panel_overlay()
                                .child(crate::ui::chat_switch_skeleton::waiting_sign(&d.id, p)),
                        ),
                        CoverFrame::Failed => c.child(crate::ui::webview_skeleton::error_card(
                            "This chat didn't open",
                            cover_hint,
                            host_link::ShellEvent::RetryChatSwitch,
                            &self.tx,
                            p,
                        )),
                    }),
            )
            .into_any_element()
    }
}

// Until the page has a frame its own wait or Retry must stand alone.
// Asking for a tab again cannot repair a panel that failed to load.
fn can_cover_chat(view: &str, alive: bool, panel: CoverFrame) -> bool {
    view == crate::host::webview_documents::CHAT_VIEW_ID && alive && panel == CoverFrame::Hidden
}

/// Причина на карточке: переключение не принято (хост/расширение не ответили)
/// или принято, но страница чата его не показала; второй повтор перезагружает
/// страницу.
fn cover_failure_hint(not_taken: bool, retries: u8) -> &'static str {
    match (not_taken, retries) {
        (true, _) => "KaminADE did not hand this session to the chat. Retry asks again.",
        (false, 0) => "The chat page has not shown this session yet. Retry asks it again.",
        (false, _) => "The chat page still does not show it. Retry reloads the chat panel.",
    }
}

#[cfg(test)]
#[path = "contributed_webview_tests.rs"]
mod tests;
