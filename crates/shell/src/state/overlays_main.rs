//! Что главное окно рисует ПОД оверлеями: скрим и призрак драга тула.
//!
//! Хвост цепочки `render`, обобщённый по типу элемента, чтобы не зависеть от места в цепочке.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use crate::ui::activity_bar::tool_glyph_split;
use crate::ui::popover::glass;
use gpui::prelude::*;
use gpui::{div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

impl RootView {
    pub(crate) fn with_main_overlays<E>(&self, root: E, p: &'static Palette) -> E
    where
        E: gpui::Styled + gpui::ParentElement + gpui::prelude::Element,
    {
        root.when(
            self.palette_open
                || self.sov.quickopen_open
                || self.sov.fif_open
                || self.sov.ws_open
                || self.quick_pick.is_some()
                || self.modal.is_some(),
            |root| {
                // Клик по скриму закрывает инпут-оверлеи: «тёмная зона» =
                // main-окно (overlay физически вырезан регионом до бокса)
                let tx = self.tx.clone();
                root.child(crate::ui::overlay_cover::overlay(
                    div()
                        .id("main-scrim")
                        .absolute()
                        .inset_0()
                        // ЛОВЕЦ КЛИКОВ, не затемнение: рисует скрим
                        // overlay-окно (оно поверх и накрывает вебвью).
                        // Пока красили оба, альфа складывалась — .6 + .6
                        // давало ≈ .84.
                        .bg(gpui::Rgba {
                            r: 0.,
                            g: 0.,
                            b: 0.,
                            a: 0.,
                        })
                        // Всё под скримом неактивно: без occlude колесо мыши
                        // доходило до редактора/списков под модалкой и
                        // прокручивало их (владелец, 2026-10-13)
                        .occlude()
                        .on_scroll_wheel(|_, _, cx| cx.stop_propagation())
                        .on_mouse_down(gpui::MouseButton::Left, move |_, _, _| {
                            let _ = tx.try_send(ShellEvent::CloseInputOverlays);
                        }),
                    0,
                ))
            },
        )
        // The tool that the pointer carries: its middle is at the pointer.
        .when_some(
            self.tool_drag.as_ref().filter(|d| d.started).map(|d| {
                (
                    d.pos,
                    // Общий реестр, а не builtin-only: у contributed-тула
                    // ghost рисовался заглушкой circle-large
                    crate::activity::lookup_any(&d.id)
                        .map(|(_, icon)| crate::activity::intern(&icon))
                        .unwrap_or("circle-large"),
                )
            }),
            |root, ((gx, gy), icon)| {
                const SIZE: f32 = 40.0;
                let p = self.theme.on_glass();
                let shadow = crate::ui::shadows::pop().to_vec();
                let ink = rgba(p.glass.ink);
                root.child(gpui::deferred(
                    glass::card(m::RADIUS_ITEM, shadow, p)
                        .absolute()
                        .left(px(gx - SIZE / 2.0))
                        .top(px(gy - SIZE / 2.0))
                        .size(px(SIZE))
                        .flex()
                        .items_center()
                        .justify_center()
                        .child(tool_glyph_split(icon, 19.0, 16.0, ink)),
                ))
            },
        )
    }
}
