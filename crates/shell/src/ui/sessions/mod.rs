//! Сайдбар сессий, разложенный по частям:
//!
//! * `actions` — что происходит по клику (активация, создание, меню);
//! * `row` — строка сессии;
//! * `rows` — порядок и место строк, выбор видимых;
//! * `header` — шапка проекта и переключатель неактивных;
//! * `pill` / `pill_menu` — hover-пилюля действий и её кнопки.
//!
//! Сборка целиком осталась в `ui::sessions_list`.

pub mod actions;
pub mod anchor;
pub(crate) mod choose;
pub mod header;
pub(crate) mod layout;
pub(crate) mod mark;
pub mod pill;
pub mod pill_menu;
pub(crate) mod press;
mod questions;
pub mod rename_row;
pub mod row;
pub(crate) mod rows;
pub mod status_dot;

#[cfg(test)]
mod layout_tests;
