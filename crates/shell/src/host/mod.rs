//! Связь с хостом kamin-host: типы событий и запросы по WS.
//!
//! Раскладка:
//!
//! * `events` — типы событий UI (`ShellEvent` и спутники), без ввода-вывода;
//! * `connect` — старт сайдкара, WS-подключение, реконнект, ре-резолв вебвью;
//! * `requests_tree` / `requests_search` — запросы данных для дерева и поиска;
//! * `status`, `customize_snapshot`, `customize_manifests` — сбор счётчиков
//!   статус-бара и страниц Customize;
//! * `prefs` — app-prefs хоста (страница Settings и то, что от неё зависит);
//! * `deferred` — билеты отложенных ответов хосту, привязанные к соединению;
//! * `paths` — каталоги данных.
//!
//! Общие слоты (WS-клиент, endpoint, канал событий) живут в `host_link` —
//! он же остаётся публичным фасадом для остального шелла.

pub mod connect;
pub mod customize_manifests;
pub mod customize_snapshot;
pub(crate) mod deferred;
pub mod dialogs;
pub mod events;
pub mod events_cz;
pub mod events_editor;
pub mod events_term;
pub mod events_tree;
pub mod migrate_prod;
pub mod paths;
pub mod prefs;
pub(crate) mod rebind;
pub mod requests_search;
pub mod requests_tree;
pub(crate) mod rpc;
pub(crate) mod session_select;
pub mod show_message;
pub mod status;
mod status_refresh;
pub(crate) mod view_resolution;
pub(crate) mod webview_acks;
pub(crate) mod webview_delivery;
pub(crate) mod webview_editor;
pub(crate) mod webview_html;
pub(crate) mod webview_inbound;
pub(crate) mod webview_inventory;
pub(crate) mod webview_journal;
pub(crate) mod webview_owner;
pub(crate) mod webview_page;
pub(crate) mod webview_resolve;
pub(crate) mod webview_shim;
pub(crate) mod webview_state;
pub mod ws_events;

#[cfg(test)]
mod restore_order_tests;
#[cfg(test)]
mod webview_connection_claim_tests;
#[cfg(test)]
mod webview_owner_tests;
#[cfg(test)]
mod webview_protocol_tests;
#[cfg(test)]
mod webview_revision_tests;
#[cfg(test)]
mod webview_startup_tests;
#[cfg(test)]
mod webview_workspace_connection_tests;
#[cfg(test)]
mod workspace_test_trace;
