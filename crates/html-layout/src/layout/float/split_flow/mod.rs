//! Resolve the first formatted line by measuring the same paragraph that paints it.

mod first_line;
use crate::hooks::IntoHooked;

use crate::text::paragraph::FirstLineBreak;
use gpui::{AnyElement, Pixels};
use std::rc::Rc;

/// The probe reports the byte boundary in the shaped paragraph, including
/// control and object slots. The final build maps that boundary to text.
type Split = Rc<dyn Fn(usize, Pixels, FirstLineBreak) -> AnyElement>;

pub fn first_line(build: Split) -> AnyElement {
    first_line::FirstLine(build).hooked()
}
