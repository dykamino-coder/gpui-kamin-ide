//! Секция contributed-вебвью (`WebviewView` расширения) внутри панели:
//! создание вью, крышка-скелет, ошибка загрузки и повтор.

use super::loader_cover::{CoverFrame, cover_step};
use gpui::prelude::*;
use gpui::{AnyElement, Context, div, px};
use kamin_theme::Palette;

use crate::colors::rgba;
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
        // Состояние ожидания для скелета/ошибки: (секунды, попытка,
        // бюджет исчерпан). Пока вью жив — None, тело рисует вебвью.
        let load = if alive {
            None
        } else {
            let secs = self
                .view_resolve_start
                .get(&owner)
                .map(|t| t.elapsed().as_secs())
                .unwrap_or(0);
            let tries = self.view_resolve_tries.get(&owner).copied().unwrap_or(0);
            Some((secs, tries, tries >= 45))
        };
        // Шторка переключения чата: грейс → 1.0 → фейд 140 мс → снята.
        // Срок по этапу (`chat_switch_retry.rs`): 2,5 с до принятия
        // переключения, дольше — пока страница догоняет принятое; по сроку —
        // ошибка с причиной и повтором, а не снятие над неготовым чатом.
        // Грейс: ТЁПЛАЯ сессия подтверждается (bridgeShowing false→true)
        // за доли секунды — шторка не показывается вовсе, переключение
        // выглядит мгновенным. Холодная не успевает — шторка как раньше.
        let cover_timeout_ms = self.cover_timeout_ms();
        const COVER_FADE_MS: f32 = 140.0;
        const COVER_GRACE_MS: u128 = 250;
        let chat_cover = cover_step(
            self.chat_cover,
            cover_timeout_ms,
            if self.cover_skip_grace {
                0
            } else {
                COVER_GRACE_MS
            },
            COVER_FADE_MS,
        );
        let covers_chat = d.id == crate::host::webview_documents::CHAT_VIEW_ID;
        let cover_hint = cover_failure_hint(self.cover_expect_fresh, self.cover_retries);
        #[cfg(debug_assertions)]
        let covers_chat = covers_chat || d.id == crate::native_acceptance::VIEW;
        // CEF may still be recovering at 20s (12s per attempt, two retries).
        // Do not charge the deadline of a previous document to its replacement.
        let panel = if visible && alive {
            self.webview_cover
                .entry(owner.clone())
                .or_default()
                .frame(crate::web::panel_load(&d.id), std::time::Instant::now())
        } else {
            self.webview_cover.remove(&owner);
            CoverFrame::Hidden
        };
        let cover = match panel {
            CoverFrame::Shown(opacity) => Some(opacity),
            _ => None,
        };
        let pending = load.is_some_and(|(_, _, exhausted)| !exhausted)
            || cover.is_some()
            || self.chat_cover.is_some_and(|(started, cleared)| {
                cleared.map_or(started.elapsed().as_millis() < cover_timeout_ms, |at| {
                    at.elapsed().as_millis() < COVER_FADE_MS as u128
                })
            });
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
                    // `.loader`: крышка поверх вебвью, пока он не
                    // отрисовался (спиннер 22 на bg-surface)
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
                    .when_some(cover, |c, opacity| {
                        c.child(
                            crate::ui::webview_body::panel_overlay()
                                .flex()
                                .items_center()
                                .justify_center()
                                .child(crate::backdrop::panel_ground(p))
                                .opacity(opacity)
                                .child(crate::ui::waiting::waiting(
                                    gpui::SharedString::from(format!("wvspin:{}", d.id)),
                                    22.0,
                                    rgba(p.text_muted),
                                )),
                        )
                    })
                    // Шторка переключения скрывает прежнее содержимое чата;
                    // по сроку без подтверждения — ошибка с повтором (H06).
                    .when(covers_chat, |c| match chat_cover {
                        CoverFrame::Hidden => c,
                        CoverFrame::Shown(opacity) => c.child(
                            crate::ui::webview_body::panel_overlay()
                                .opacity(opacity)
                                .child(crate::ui::chat_switch_skeleton::chat_switch_skeleton(p)),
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
