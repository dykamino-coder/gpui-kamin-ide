//! Редактор: части панели табов.
//!
//! Вынесено по `plan/100-refactor-250.md`.

pub mod scrollbar;
pub(crate) mod tab_chrome;
pub mod tab_item;
pub mod tab_menu;
pub mod tab_name;
pub(crate) mod tab_overflow_chrome;
pub mod tabs_overflow;

#[cfg(test)]
mod short_file_scroll_tests;
