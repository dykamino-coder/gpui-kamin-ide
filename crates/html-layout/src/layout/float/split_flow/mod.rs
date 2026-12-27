//! Абзац, разрезанный по текстовому смещению во время layout: первая
//! отформатированная строка в собственном стиле `::first-line`, остальное под ней
//! (`FirstLine`). Ширина контейнера известна только при измерении, а дерево нельзя
//! строить во время layout, поэтому измерение считает лишь разрез и высоту;
//! поддерево строится при prepaint.

use gpui::{AnyElement, Pixels};
use std::rc::Rc;
mod first_line;
mod line_input;
pub use first_line::FirstLine;
pub use line_input::LineInput;

/// Строит поддерево по месту разреза текста (в байтах).
pub type Split = Rc<dyn Fn(usize, Pixels) -> AnyElement>;

/// Где текст расстаётся с плавающим блоком.
#[derive(Clone, Copy, Default)]
struct Cut {
    /// Смещение разреза в байтах.
    at: usize,
    /// Ширина коробки на замере — по ней собирается дерево.
    width: Pixels,
}
