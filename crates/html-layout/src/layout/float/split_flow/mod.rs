//! Resolve the first formatted line by measuring the same paragraph that paints it.

mod first_line;
pub use first_line::FirstLine;

use crate::text::paragraph::FirstLineBreak;
use gpui::{AnyElement, Pixels};
use std::rc::Rc;

/// The probe reports the byte boundary in the shaped paragraph, including
/// control and object slots. The final build maps that boundary to text.
pub type Split = Rc<dyn Fn(usize, Pixels, FirstLineBreak) -> AnyElement>;
