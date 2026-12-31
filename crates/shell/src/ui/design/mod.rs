//! Панель Design по частям:
//!
//! * `layout` — каркас: секции и блоки;
//! * `tokens` — токены (имя, значение, образец цвета);
//! * `samples_*` — живые семплы контролов.
//!
//! Сборка панели целиком осталась в `ui::design_panel`.

mod behavior;
pub mod catalog;
pub mod components;
mod directory;
mod inline;
pub mod layout;
mod local;
mod overview;
mod rating;
mod readout;
mod results;
pub mod samples_chrome;
pub mod samples_input;
pub mod samples_nav;
pub mod samples_tree;
mod showcase;
pub mod tokens;
pub mod tokens_page;
