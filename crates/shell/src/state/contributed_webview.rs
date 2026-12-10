//! Секция contributed-вебвью (`WebviewView` расширения) внутри панели:
//! создание вью, крышка-скелет, ошибка загрузки и повтор.
//!
//! Вынесено из `root.rs` без изменения поведения.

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
        let alive = crate::ui::chat_webview::has_html(&d.id);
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
        // Срок `COVER_TIMEOUT_MS = 2500`, как в оригинале; по сроку без
        // подтверждения — ошибка с повтором, а не снятие над неготовым чатом.
        // Грейс: ТЁПЛАЯ сессия подтверждается (bridgeShowing false→true)
        // за доли секунды — шторка не показывается вовсе, переключение
        // выглядит мгновенным. Холодная не успевает — шторка как раньше.
        const COVER_TIMEOUT_MS: u128 = 2500;
        const COVER_FADE_MS: f32 = 140.0;
        const COVER_GRACE_MS: u128 = 250;
        let chat_cover = cover_step(
            self.chat_cover,
            COVER_TIMEOUT_MS,
            if self.cover_skip_grace {
                0
            } else {
                COVER_GRACE_MS
            },
            COVER_FADE_MS,
        );
        let covers_chat = d.id == crate::ui::chat_webview::CHAT_VIEW_ID;
        #[cfg(debug_assertions)]
        let covers_chat = covers_chat || d.id == crate::native_acceptance::VIEW;
        // Крышка: непрозрачна до готовности, потом фейд 180 мс
        // (`.loader` → `.loaderHidden`)
        const FADE_MS: f32 = 180.0;
        // `LOAD_WATCHDOG_MS`: html есть, а вью так и не ожил — вместо крышки
        // карточка Retry (`WebviewPanelView.tsx:26-31`)
        const LOAD_WATCHDOG_MS: u128 = 20_000;
        let mut stalled = false;
        let cover = if crate::ui::chat_webview::has_html(&d.id) {
            let pinged = crate::web::ready(&d.id);
            let e = self
                .webview_cover
                .entry(owner.clone())
                .or_insert_with(|| (std::time::Instant::now(), None));
            if e.1.is_none() && pinged {
                e.1 = Some(std::time::Instant::now());
            }
            stalled = crate::web::failed(&d.id)
                || (e.1.is_none() && e.0.elapsed().as_millis() >= LOAD_WATCHDOG_MS);
            match e.1 {
                None => Some(1.0_f32),
                Some(t) => {
                    let k = t.elapsed().as_millis() as f32 / FADE_MS;
                    if k < 1.0 { Some(1.0 - k) } else { None }
                }
            }
        } else {
            None
        };
        let pending = load.is_some_and(|(_, _, exhausted)| !exhausted)
            || cover.is_some()
            || self.chat_cover.is_some_and(|(started, cleared)| {
                cleared.map_or(started.elapsed().as_millis() < COVER_TIMEOUT_MS, |at| {
                    at.elapsed().as_millis() < COVER_FADE_MS as u128
                })
            });
        if visible && pending {
            self.schedule_loader_tick(cx);
        }
        div()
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
                        ("Tool", crate::ui::panel_placeholder::SlotIcon::RightTop),
                        load,
                        &self.tx,
                        p,
                    ))
                    // `.loader`: крышка поверх вебвью, пока он не
                    // отрисовался (спиннер 22 на bg-surface)
                    .when(stalled, |c| {
                        c.child(
                            div()
                                .absolute()
                                .inset_0()
                                .bg(rgba(p.bg_surface))
                                .child(crate::ui::webview_skeleton::load_error(&d.id, &self.tx, p)),
                        )
                    })
                    .when_some(cover.filter(|_| !stalled), |c, opacity| {
                        c.child(
                            div()
                                .absolute()
                                // Те же отступы и радиус, что у готового вью
                                // (webview_body: p(8) + RADIUS_MD) — крышка
                                // выглядит как карточка, а не заливка в края.
                                .inset(px(8.0))
                                .rounded(px(kamin_metrics::RADIUS_MD))
                                .flex()
                                .items_center()
                                .justify_center()
                                .bg(rgba(p.bg_surface))
                                .opacity(opacity)
                                .child(crate::ui::icon::spinner_ring(
                                    gpui::SharedString::from(format!("wvspin:{}", d.id)),
                                    22.0,
                                    {
                                        let mut c = rgba(p.text_primary);
                                        c.a = 0.16;
                                        c
                                    },
                                    rgba(p.accent_action),
                                )),
                        )
                    })
                    // Шторка переключения скрывает прежнее содержимое чата;
                    // по сроку без подтверждения — ошибка с повтором (H06).
                    .when(covers_chat, |c| match chat_cover {
                        CoverFrame::Hidden => c,
                        CoverFrame::Shown(opacity) => {
                            c.child(
                                // Отступы как у готового вью (webview_body p(8)):
                                // шторка — карточка, а не заливка до краёв панели.
                                div().absolute().inset(px(8.0)).opacity(opacity).child(
                                    crate::ui::chat_switch_skeleton::chat_switch_skeleton(p),
                                ),
                            )
                        }
                        CoverFrame::Failed => c.child(crate::ui::webview_skeleton::error_card(
                            "This chat didn't open",
                            "The session did not answer in time.",
                            host_link::ShellEvent::RetryChatSwitch,
                            &self.tx,
                            p,
                        )),
                    }),
            )
            .into_any_element()
    }
}
