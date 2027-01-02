//! Секция contributed-вебвью (`WebviewView` расширения) внутри панели:
//! создание вью, крышка-скелет, ошибка загрузки и повтор.

use super::loader_cover::CoverFrame;
use gpui::prelude::*;
use gpui::{AnyElement, Context, div, px};
use kamin_theme::Palette;

use crate::host_link;
use crate::root::{RootView, webview_body_dyn};

impl RootView {
    /// The panel has waited since the start of the program for its extension:
    /// the sign that stands there stays, without a new pause.
    pub(super) fn goes_on_waiting(&mut self, view: &str) {
        let owner = crate::host::webview_owner::key(view);
        self.webview_cover
            .entry(owner)
            .or_insert_with(|| super::loader_schedule::PanelCover::since(crate::host_link::t0()));
    }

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
            let elapsed = self.view_resolve_at.get(&owner).map(|t| t.elapsed());
            if visible && super::loader_schedule::should_retry(tries, elapsed) {
                if tries >= 45 {
                    host_link::view_resolution()
                        .lock()
                        .unwrap()
                        .retry_missing(&owner);
                }
                self.view_resolve_at
                    .insert(owner.clone(), std::time::Instant::now());
                self.view_resolve_tries
                    .insert(owner.clone(), (tries + 1).min(45));
                host_link::resolve_webview(d.id.clone());
            }
            if visible && let Some(at) = self.view_resolve_at.get(&owner) {
                let tries = self.view_resolve_tries.get(&owner).copied().unwrap_or(0);
                crate::web::respawn::panel_at(*at + super::loader_schedule::interval(tries));
            }
        } else {
            self.view_resolve_tries.remove(&owner);
            self.view_resolve_start.remove(&owner);
        }
        // The wait of the panel is one: for its page, then for the first frame.
        // Do not charge the deadline of a previous document to its replacement.
        let (panel, waited, tick) = if visible {
            let now = std::time::Instant::now();
            let phase = if alive {
                crate::web::panel_load(&d.id)
            } else {
                crate::web::PanelLoad::Loading
            };
            let cover = self.webview_cover.entry(owner.clone()).or_default();
            if let Some(since) = self.zen.waits_since(&d.id) {
                cover.began(since);
            }
            let panel = cover.frame(phase, now);
            crate::web::page_head::waits(&d.id, cover.waits_since());
            (panel, cover.waited(now), cover.needs_tick(panel))
        } else {
            self.webview_cover.remove(&owner);
            (CoverFrame::Hidden, std::time::Duration::ZERO, false)
        };
        // A chat of Zen is under a cover with the sign of the same wait.
        let waited = if self.zen.covers(&d.id, std::time::Instant::now()) {
            std::time::Duration::ZERO
        } else {
            waited
        };
        // Состояние ожидания для скелета/ошибки: (сколько, бюджет исчерпан). Пока вью жив — None, тело рисует вебвью.
        let load = if alive {
            None
        } else {
            let tries = self.view_resolve_tries.get(&owner).copied().unwrap_or(0);
            Some((waited, tries >= 45))
        };
        // The choice of a chat (`cover_step`): the chat before stays for a short
        // wait, an old picture of the page does not.
        let chat_cover = self.chat_cover_frame();
        let covers_chat = can_cover_chat(&d.id, alive, panel);
        let cover_hint = cover_failure_hint(self.cover_expect_fresh, self.cover_retries);
        #[cfg(debug_assertions)]
        let covers_chat = covers_chat || d.id == crate::native_acceptance::VIEW;
        let pending_chat = covers_chat
            && chat_cover != CoverFrame::Failed
            && (chat_cover != CoverFrame::Hidden || matches!(self.chat_cover, Some((_, None))));
        if visible && (tick || pending_chat) {
            self.schedule_loader_tick(cx);
        }
        let behind = alive && self.zen_left_behind(&d.id);
        let covered = !alive || pending_chat || behind || panel != CoverFrame::Hidden;
        let unseen = alive
            && (behind
                || panel != CoverFrame::Hidden
                || (covers_chat && chat_cover != CoverFrame::Hidden));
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
                    .child(crate::ui::webview_body::page_place(
                        webview_body_dyn(
                            d.id.clone(),
                            alive,
                            alive,
                            ("Tool", crate::ui::panel_placeholder::SlotIcon::RightTop),
                            load,
                            &self.tx,
                            p,
                        ),
                        unseen,
                    ))
                    .when(panel == CoverFrame::Failed, |c| {
                        c.child(crate::ui::webview_skeleton::page_error(&d.id, &self.tx, p))
                    })
                    .when(
                        alive && matches!(panel, CoverFrame::Quiet | CoverFrame::Shown),
                        |c| c.child(crate::ui::webview_skeleton::skeleton(&d.id, waited)),
                    )
                    // Шторка переключения скрывает прежнее содержимое чата;
                    // по сроку без подтверждения — ошибка с повтором (H06).
                    .when(covers_chat, |c| match chat_cover {
                        CoverFrame::Hidden => c,
                        CoverFrame::Quiet => c.child(crate::ui::webview_skeleton::skeleton(
                            &d.id,
                            std::time::Duration::ZERO,
                        )),
                        CoverFrame::Shown => c.child(crate::ui::webview_skeleton::skeleton(
                            &d.id,
                            self.chat_cover_waited(),
                        )),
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
