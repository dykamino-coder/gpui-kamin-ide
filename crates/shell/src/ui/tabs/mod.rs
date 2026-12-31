//! Табы сессий в титлбаре: чип и переполнение.

pub mod chip;
pub mod chip_action;
pub mod chip_leading;
pub mod chip_style;
pub(crate) mod names;
pub mod overflow;
pub(crate) mod room;
pub(crate) mod widths;

#[cfg(test)]
mod activation_tests;
