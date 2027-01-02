//! Состояние приложения: `RootView` и его методы по доменам.
//!
//! Домены разнесены по файлам, чтобы каждый читался целиком:
//! `splitters` — драг раскладки, `contributed` — вью расширений,
//! `tools` — тело активного тула слота.

mod browser_address;
pub mod canvas_layers;
pub(crate) mod chat_switch_retry;
pub mod chrome;
pub mod columns;
pub mod consts;
pub mod drag;
pub mod drop_hints;
mod editor_close;
pub(crate) mod editor_minimap_sync;
pub mod editor_save;
pub mod editor_tab;
mod editor_writes;
pub(crate) mod extension_documents;
pub mod init;
pub(crate) mod input_value;
pub mod metrics;
pub mod model;
pub mod model_customize;
pub mod model_editor;
pub mod model_search;
pub mod model_term;
pub mod overlay_query;
pub mod overlay_stack;
pub mod overlays_main;
#[cfg(test)]
mod pointer_tests;
pub mod popovers;
pub(crate) mod session_delete;
#[cfg(test)]
mod tree_command_tests;
pub mod tree_keys;
pub mod tree_select;
pub mod tree_store;
pub mod view;

pub mod contributed;
pub mod contributed_webview;
mod editor_consent;
mod editor_delete;
pub(crate) mod editor_journal;
mod editor_move;
mod editor_names;
mod editor_owners;
mod editor_transition;
pub mod events;
mod file_queue;
pub mod file_tree_body;
pub mod frame;
pub mod frame_ctx;
pub mod fs_ops;
mod handle_hover;
pub mod handlers;
pub mod handlers_mouse;
pub(crate) mod hover_pill;
pub(crate) mod layout_flags;
mod loader_cover;
mod loader_schedule;
mod loader_tick;
mod quit;
mod release;
pub(crate) mod rename_transition;
mod reveal_slot;
pub(crate) mod right_aside;
mod session_keys;
pub(crate) mod session_select;
pub(crate) mod session_stash;
mod session_store;
pub mod splitters;
pub mod term_find;
pub mod term_grid;
mod term_input;
mod term_mouse;
mod term_paste;
mod term_text_input;
pub mod terminal_body;
pub mod toast_owners;
pub(crate) mod tool_keys;
pub mod tools;

mod editor_panels;
mod page_modal;
mod page_windows;
pub(crate) mod style;
mod sync_web_visibility;
mod webview_visibility;
pub(crate) mod zen;

#[cfg(test)]
mod focus_keymap_tests;
