//! Строка дерева, стоящая вместо содержимого папки.

use crate::ui::pane::tree::note;
use gpui::prelude::*;
use gpui::{AnyElement, MouseButton};
use kamin_theme::Palette;

/// `Loading…` / `(empty)`. ПКМ по ней НЕ открывает меню корня.
pub(crate) fn note_row(text: &'static str, depth: usize, p: &Palette) -> AnyElement {
    note(text, depth as f32, p)
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
        .into_any_element()
}
