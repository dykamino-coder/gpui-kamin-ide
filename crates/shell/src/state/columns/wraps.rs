//! Обёртки колонок с ручкой сплиттера у левого края каждой.

use crate::root::DragKind;
use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{AnyElement, Context, IntoElement, div, px};
use kamin_metrics as m;

impl RootView {
    pub(crate) fn column_wraps(
        &mut self,
        cx: &mut Context<Self>,
        [main_column, file_column, right_column_el]: [AnyElement; 3],
        [sidebar_w, file_w, right_w]: [f32; 3],
        no_sessions: bool,
    ) -> [Option<AnyElement>; 3] {
        let main = self.layout.main_visible;
        let file = !no_sessions && crate::layout_visibility::file_column_visible(&self.layout);
        let right = !no_sessions
            && crate::layout_visibility::right_column_visible(&self.layout_on_screen());
        // Both strips stay clickable even when the normal panel minima no
        // longer fit. Only the on-screen minimum changes, never the snapshot.
        let left = m::LEFT_RAIL_WIDTH
            + if self.layout.sidebar_visible {
                sidebar_w
            } else {
                0.
            };
        let available = self.main_viewport.0 - left - m::RIGHT_RAIL_WIDTH - m::gap();
        let count = u8::from(main) + u8::from(file) + u8::from(right);
        let minimum = px((available / f32::from(count.max(1))).clamp(0., m::PANEL_MIN_SIZE));
        let main_wrap: AnyElement = div()
            .flex_1()
            .min_w(minimum)
            .h_full()
            .child(main_column)
            .into_any_element();
        let file_fills = !main && file;
        let right_fills = !main && !file;
        let mut file_wrap_el = div().relative().h_full().min_w(minimum);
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
        let mut right_wrap_el = div().relative().h_full().min_w(minimum);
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
        [
            main.then_some(main_wrap),
            file.then_some(file_wrap),
            right.then_some(right_wrap),
        ]
    }
}

#[cfg(test)]
mod tests;
