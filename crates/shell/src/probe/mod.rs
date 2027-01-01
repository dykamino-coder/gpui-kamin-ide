//! Отладочный канал probe: как автотесты и я смотрим на живое окно.
//!
//! * `registry` — границы регионов, снятые на прошлом кадре (кто где лежит);
//! * `host` + `cmds` — приём команд по TCP и их разбор;
//! * `emit*` — искусственные события (открыть меню, показать тост);
//! * `input`, `keys` — синтетические мышь и клавиатура;
//! * `shot` — снимок окна, `shot_region` — одной области;
//! * `wv_eval` — ответ страницы вью на `wveval`.

#[cfg(feature = "probe")]
pub mod cmds;
pub mod emit;
pub mod emit_tools;
pub mod emit_ui;
pub mod emit_view;
#[cfg(feature = "probe")]
pub mod file_drop;
pub mod host;
pub mod input;
#[cfg(feature = "probe")]
pub mod keyboard;
pub mod keys;
pub mod registry;
#[cfg(feature = "probe")]
pub mod memory;
#[cfg(feature = "probe")]
pub mod resources;
pub mod shot;
#[cfg(feature = "probe")]
pub mod shot_region;
#[cfg(feature = "probe")]
pub mod wv_eval;
