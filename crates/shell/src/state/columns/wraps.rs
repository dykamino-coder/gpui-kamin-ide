//! Обёртки колонок с ручкой сплиттера у левого края каждой.

use crate::root::DragKind;
use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{AnyElement, Context, IntoElement, div, px};
use kamin_metrics as m;

/// Готовые элементы строки тела в порядке слева направо.
pub(crate) struct Wraps {
    pub main_wrap: AnyElement,
    pub file_wrap: AnyElement,
    pub right_wrap: AnyElement,
}

impl RootView {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn column_wraps(
        &mut self,
        cx: &mut Context<Self>,
        main_column: AnyElement,
        file_column: AnyElement,
        right_column_el: AnyElement,
        file_w: f32,
        right_w: f32,
    ) -> Wraps {
        let main_wrap: AnyElement = div()
            .flex_1()
            .min_w(px(m::PANEL_MIN_SIZE))
            .h_full()
            .child(main_column)
            .into_any_element();
        // `fileFills` — main скрыт и File видна: колонка тянется на всё
        // освободившееся место вместо фиксированной ширины
        let main_column_present = self.cz.customize_open || self.layout.main_visible;
        let file_shown = crate::layout_visibility::file_column_visible(&self.layout);
        let file_fills = !main_column_present && file_shown;
        let right_fills = !main_column_present && !file_shown;
        let mut file_wrap_el = div().relative().h_full().min_w(px(m::PANEL_MIN_SIZE));
        file_wrap_el = if file_fills {
            file_wrap_el.flex_1()
        } else {
            // `.filePanel { flex-shrink: 1 }` + `minWidth: 100`.
            // Сохранённое число — ширина КАРТЫ, а `gap_wrap` съедает зазор.
            file_wrap_el.w(px(file_w + m::gap()))
        };
        let file_wrap: AnyElement = file_wrap_el
            .child(file_column)
            .child(self.splitter(DragKind::MainFile, cx))
            .into_any_element();
        let mut right_wrap_el = div().relative().h_full().min_w(px(m::PANEL_MIN_SIZE));
        right_wrap_el = if right_fills {
            right_wrap_el.flex_1()
        } else {
            // The saved width holds the strip of tools too; the gaps are the
            // margins of `gap_wrap`.
            right_wrap_el.w(px(right_w - m::RIGHT_RAIL_WIDTH + m::gap()))
        };
        let right_wrap: AnyElement = right_wrap_el
            .child(right_column_el)
            // In fill mode there is nothing to drag.
            .when(!right_fills, |el| {
                el.child(self.splitter(DragKind::FileRight, cx))
            })
            .into_any_element();
        Wraps {
            main_wrap,
            file_wrap,
            right_wrap,
        }
    }
}
