//! Строка дерева, стоящая вместо содержимого папки.

use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Every line of the tree has this height: the list counts on it.
pub(crate) const ROW_H: f32 = 22.0;

/// `Loading…` / `(empty)`.
pub(crate) fn note_row(text: &'static str, depth: usize, p: &Palette) -> AnyElement {
    div()
        .w_full()
        .h(px(ROW_H))
        .flex()
        .items_center()
        .pl(px(depth as f32 * 12.0 + 8.0))
        .text_size(px(m::FS_XS))
        .text_color(rgba(p.text_muted))
        // ПКМ по вспомогательной строке НЕ открывает меню корня
        .on_mouse_down(gpui::MouseButton::Right, |_, _, cx| cx.stop_propagation())
        .child(text)
        .into_any_element()
}
