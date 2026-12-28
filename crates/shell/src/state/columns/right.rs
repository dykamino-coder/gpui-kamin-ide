//! The right column: two panels that are shown independently. One that is left
//! alone takes the whole height. Their tools stand in the strip at the edge of
//! the window (`right_rails`).

use crate::activity::PanelSlot;
use crate::probe::registry::probe_area;
use crate::root::DragKind;
use crate::state::model::RootView;
use crate::ui::webview_body::gap_wrap;
use gpui::prelude::*;
use gpui::{AnyElement, Context, IntoElement, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

impl RootView {
    pub(crate) fn right_column(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        p: &'static Palette,
    ) -> AnyElement {
        let top_on = self.layout.right_panel_top_visible;
        let bottom_on = self.layout.right_panel_bottom_visible;
        let both = top_on && bottom_on;
        let split = self.right_split;
        // Высота колонки ИЗ ВЬЮПОРТА, не из probe: замер прошлого кадра
        // на прыжке размера (restore из maximize) давал верхней карте
        // высоту больше колонки, и нижняя (flex_basis 0 → нулевой вес
        // сжатия) обнулялась — «панель пропала» (аудит ресайза, ф.1/2).
        // Колонка всегда во всю высоту body — формула точна на ЭТОМ кадре.
        let col_h = m::body_height(window.viewport_size().height.into());
        let mut right_col = div()
            .relative()
            // Досье 56 — КОЛОНКА; `right-top` это её верхняя карта,
            // общий регион давал им один кроп
            .child(probe_area("right-panel-column"))
            .flex()
            .flex_col()
            .size_full()
            .min_w(px(0.))
            // `.column { min-height: 0 }` (`RightPanel.module.css:10`)
            .min_h(px(0.));
        if top_on {
            let card = self.right_card(PanelSlot::RightTop, p, window, cx);
            right_col = right_col.child(
                div()
                    .map(|d| {
                        if both {
                            d.h(px((split * (col_h - m::gap())).max(0.0)))
                        } else {
                            d.flex_1().min_h(px(0.))
                        }
                    })
                    .w_full()
                    .child(gap_wrap(card)),
            );
        }
        if bottom_on {
            let card = self.right_card(PanelSlot::RightBottom, p, window, cx);
            right_col = right_col.child(
                div()
                    .relative()
                    .flex_1()
                    .min_h(px(0.))
                    .min_w(px(0.))
                    .child(gap_wrap(card))
                    .when(both, |el| {
                        el.mt(px(m::gap()))
                            .child(self.splitter(DragKind::RightSplit, cx))
                    }),
            );
        }
        right_col.into_any_element()
    }

    /// Тело карты правого слота: активный тул или плейсхолдер «Open tool».
    /// Правые карты БЕЗ таб-стрипа (как оригинал): тулы и «…» — в РЕЙЛЕ,
    /// карта = чистое тело активного тула (activity-модель, не хардкод).
    fn right_card(
        &mut self,
        slot: PanelSlot,
        p: &'static Palette,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let (id, title, icon) = match slot {
            PanelSlot::RightTop => (
                "right-top",
                "Right",
                crate::ui::panel_placeholder::SlotIcon::RightTop,
            ),
            _ => (
                "right-bottom",
                "Right Bottom",
                crate::ui::panel_placeholder::SlotIcon::RightBottom,
            ),
        };
        let body = self.headed_tool(slot, p, window, cx);
        crate::ui::card::card(
            p,
            div()
                .id(id)
                .relative()
                .size_full()
                .child(probe_area(id))
                .children(self.card_drop_hint_top(slot, p))
                .child(match body {
                    Some(el) => el,
                    None => crate::ui::panel_placeholder::panel_placeholder_ex(
                        title,
                        "Open new tool or drag-n-drop tool from other panels",
                        icon,
                        // `PanelPlaceholder` всегда `popDirection="up"`
                        Some(crate::ui::slot_panel::open_tool_btn(
                            slot, true, &self.tx, p,
                        )),
                        p,
                    ),
                })
                .into_any_element(),
        )
    }
}
