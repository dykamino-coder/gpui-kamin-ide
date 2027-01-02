//! The start screen as Windows draws it: pictures made once, which the
//! compositor of Windows turns, scales and fades. No frame of it is ours, so it
//! moves as smoothly while every thread of the program is busy, and a picture
//! that is gone leaves nothing behind.

pub(super) mod art;
mod curve;
mod shades;
pub(super) mod sign;
pub(super) mod tree;
pub(super) mod words;
