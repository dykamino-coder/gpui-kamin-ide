//! Sidecar, WS и ре-резолв вебвью.

use crate::events::CzEvent;
pub use crate::events::ShellEvent;
use crate::host::paths::{data_dirs, dev_repo};
use crate::host::{deferred, rebind, status::request_status};
use crate::host_link::{EVENT_TX, client_slot, t0};
use kamin_sidecar::{HostConfig, HostEndpoint, HostMode, HostState};
use kamin_ws::WsClient;
use serde_json::Value;
use smol::channel::Sender;
use std::sync::Arc;
use std::time::Duration;

pub(crate) use super::webview_resolve::request_view;
pub use super::webview_resolve::resolve_webview;

static HOST: std::sync::OnceLock<HostState> = std::sync::OnceLock::new();

/// The window is gone: ask the host to save its settings and exit.
pub fn stop() {
    if let Some(state) = HOST.get() {
        state.stop();
    }
}

/// Старт всей связки. Дёргается один раз из main.
pub fn start(tx: Sender<ShellEvent>) {
    let _ = EVENT_TX.set(tx.clone());
    #[cfg(debug_assertions)]
    if crate::native_acceptance::config::Config::from_env().no_host {
        return;
    }
    let (data_dir, cache_dir) = data_dirs();
    let _ = std::fs::create_dir_all(&data_dir);
    let _ = std::fs::create_dir_all(&cache_dir);

    let state = HOST.get_or_init(HostState::default).clone();
    let state_for_reconnect = state.clone();
    let tx_endpoint = tx;

    // runtime/kamin-host.mjs рядом с exe выбирает packaged-режим, иначе dev-репо.
    let runtime_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("runtime")))
        .filter(|d| d.join("kamin-host.mjs").is_file());
    let mode = match runtime_dir {
        Some(runtime_dir) => HostMode::Runtime { runtime_dir },
        None => HostMode::DevRepo {
            repo_root: dev_repo(),
        },
    };
    super::webview_html::claim_legacy(&data_dir, &cache_dir);
    super::webview_inventory::start(&mode, &data_dir, &cache_dir, tx_endpoint.clone());
    kamin_sidecar::start(
        HostConfig {
            mode,
            app_version: env!("CARGO_PKG_VERSION"),
            data_dir,
            cache_dir,
            // «Open with KaminIDE» на холодном старте: host сам создаст/
            // активирует сессию в папке (host-main.ts openFolderPath).
            open_folder: crate::win_integration::stored_launch_folder(),
        },
        state,
        Arc::new(move |endpoint| {
            let _ = tx_endpoint.try_send(ShellEvent::HostReady(endpoint.clone()));
            connect_ws(endpoint, tx_endpoint.clone(), state_for_reconnect.clone());
        }),
    );
}

/// Вебвью-id синхронны с картами root.rs.
pub const KNOWN_WEBVIEWS: &[&str] = &[
    "claudeBridgeChat",
    "claudeBridgePlanView",
    "claudeBridgeConsoleView",
];

// Registration permits routing. Only views requested by the UI or the
// activity bar should reconnect automatically after a host restart.
static DYNAMIC: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, bool>>> =
    std::sync::LazyLock::new(Default::default);

pub fn register_dynamic_webview(id: &str) {
    DYNAMIC.lock().unwrap().entry(id.into()).or_default();
}

pub fn webview_known(id: &str) -> bool {
    KNOWN_WEBVIEWS.contains(&id) || DYNAMIC.lock().unwrap().contains_key(id)
}

pub(super) fn mark_open(id: &str) {
    if !KNOWN_WEBVIEWS.contains(&id)
        && let Some(open) = DYNAMIC.lock().unwrap().get_mut(id)
    {
        *open = true;
    }
}

pub(super) fn open_views() -> Vec<String> {
    let views = DYNAMIC.lock().unwrap();
    KNOWN_WEBVIEWS
        .iter()
        .map(|id| (*id).to_owned())
        .chain(
            views
                .iter()
                .filter(|(_, open)| **open)
                .map(|(id, _)| id.clone()),
        )
        .collect()
}

/// Retry через RETRY_DELAY_MS только к тому же хосту; новый ведёт on_endpoint.
pub(crate) fn connect_ws(endpoint: HostEndpoint, tx: Sender<ShellEvent>, state: HostState) {
    std::thread::spawn(move || {
        // Поколение этой попытки: ответы на её запросы уходят только ей.
        static GENERATIONS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let generation = GENERATIONS.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        let on_event_tx = tx.clone();
        let on_event: kamin_ws::EventListener = Arc::new(move |channel: &str, payload: &Value| {
            crate::host::ws_events::dispatch(&on_event_tx, channel, payload);
        });
        // host→клиент запросы (shell.*): showMessage → тост (кнопки-actions —
        // с интерактивными тостами); остальные диалоги — следующая фаза.
        let req_tx = tx.clone();
        let on_host_request: kamin_ws::HostRequestHandler = Arc::new(
            move |req_id: u64, method: &str, params: &[Value]| match method {
                // QuickPick: (items, options) — ответ после выбора юзера
                // (ответ по билету из root по QuickPickResolve)
                "shell.showQuickPick" => {
                    let items = params.first().cloned().unwrap_or(Value::Array(vec![]));
                    let options = params.get(1).cloned().unwrap_or(Value::Null);
                    let ticket = deferred::defer(generation, req_id);
                    let _ = req_tx.try_send(ShellEvent::QuickPickShow(ticket, items, options));
                    kamin_ws::HostReply::Later
                }
                "shell.showMessage" => {
                    // (severity, message, items?) → тост + system-лог.
                    // С items — sticky-тост с кнопками, ответ хосту отложен
                    // (клик по кнопке = выбранный item; dismiss = null).
                    let severity = params.first().and_then(Value::as_str).unwrap_or("info");
                    let message = params
                        .get(1)
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let level: &'static str = match severity {
                        "error" => "error",
                        "warning" => "warning",
                        _ => "info",
                    };
                    let _ = req_tx.try_send(ShellEvent::Cz(CzEvent::SystemLog(
                        level,
                        "host".into(),
                        message,
                    )));
                    // Тост с кнопками отвечает позже — по билету.
                    let has_items = crate::host::show_message::has_actions(params);
                    let ticket = if has_items {
                        deferred::defer(generation, req_id)
                    } else {
                        0
                    };
                    let (toast, _) = crate::host::show_message::toast_for(ticket, params);
                    let event = match crate::host::show_message::owner_of(params) {
                        Some(owner) => ShellEvent::OwnedToast(toast, owner),
                        None => ShellEvent::Toast(toast),
                    };
                    let _ = req_tx.try_send(event);
                    if has_items {
                        kamin_ws::HostReply::Later
                    } else {
                        kamin_ws::HostReply::Now(Ok(Value::Null))
                    }
                }
                // (owner) → снять тосты владельца и вложенных путей; ожидающие
                // запросы этих тостов получают `null`, как при dismiss.
                "shell.closeMessages" => {
                    if let Some(owner) = params
                        .first()
                        .and_then(Value::as_str)
                        .and_then(crate::host::show_message::valid_owner)
                    {
                        let _ = req_tx.try_send(ShellEvent::CloseOwnedToasts(owner));
                    }
                    kamin_ws::HostReply::Now(Ok(Value::Null))
                }
                // Скрепка чата и загрузки страниц: нативные диалоги.
                // Диалог блокирует — уводим в поток, ответ отдаём позже.
                "shell.showOpenDialog" => {
                    let options = params.first().cloned().unwrap_or(Value::Null);
                    let ticket = deferred::defer(generation, req_id);
                    std::thread::spawn(move || {
                        deferred::reply(ticket, crate::host::dialogs::show_open_dialog(&options));
                    });
                    kamin_ws::HostReply::Later
                }
                "shell.showSaveDialog" => {
                    let options = params.first().cloned().unwrap_or(Value::Null);
                    let ticket = deferred::defer(generation, req_id);
                    std::thread::spawn(move || {
                        deferred::reply(ticket, crate::host::dialogs::show_save_dialog(&options));
                    });
                    kamin_ws::HostReply::Later
                }
                // env.clipboard.readText: DOM-пути у exthost нет, читаем мы.
                // arboard не требует фокуса — как в kamin-ide.
                "shell.readClipboard" => {
                    let text = arboard::Clipboard::new()
                        .and_then(|mut c| c.get_text())
                        .unwrap_or_default();
                    kamin_ws::HostReply::Now(Ok(Value::String(text)))
                }
                // Файлы и папки, скопированные в Проводнике или в дереве.
                "shell.readClipboardFiles" => {
                    kamin_ws::HostReply::Now(Ok(Value::from(crate::os_clipboard::read_files())))
                }
                // env.openExternal: ссылка/путь — системному обработчику.
                "shell.openExternal" => {
                    let target = params
                        .first()
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let ok = !target.is_empty() && open::that_detached(&target).is_ok();
                    kamin_ws::HostReply::Now(Ok(Value::Bool(ok)))
                }
                other => kamin_ws::HostReply::Now(Err(format!("not implemented: {other}"))),
            },
        );

        let (disc_tx, disc_state, own) = (tx.clone(), state.clone(), endpoint.clone());
        let on_disconnect = Arc::new(move || {
            #[cfg(test)]
            trace(format_args!("disconnect generation={generation}"));
            // Only while the slot is still this connection's: a replaced host's
            // new connection may already own it, and clearing it would cut the
            // live chat off (and, in tests, the next test's connection).
            {
                let mut slot = client_slot().lock().unwrap();
                if slot.as_ref().is_some_and(|(own, _)| *own == generation) {
                    *slot = None;
                }
            }
            super::webview_inbound::wake();
            deferred::forget(generation);
            let _ = disc_tx.try_send(ShellEvent::WsDisconnected);
            std::thread::sleep(Duration::from_millis(kamin_ws::RETRY_DELAY_MS));
            if let Some(next) = rebind::retry_target(disc_state.snapshot(), &own) {
                connect_ws(next, disc_tx.clone(), disc_state.clone());
            }
        });

        match WsClient::connect(
            endpoint.port,
            &endpoint.token,
            on_event,
            on_host_request,
            on_disconnect,
        ) {
            Ok(client) => {
                let client = Arc::new(client);
                #[cfg(test)]
                trace(format_args!(
                    "connected generation={generation} client={:p}",
                    client.as_ref()
                ));
                *client_slot().lock().unwrap() = Some((generation, client.clone()));
                super::webview_inbound::wake();
                rebind::adopt_endpoint(&endpoint, &tx);
                super::webview_state::restore_panels(&client);
                let _ = tx.try_send(ShellEvent::WsConnected);
                // Гидрация: сессии + воркспейс (re-seed на реконнект — тот же путь)
                if let Ok(snap) = client.request("kamin:sessions:list", vec![]) {
                    let _ = tx.try_send(ShellEvent::Sessions(snap));
                }
                if let Ok(ws_folder) = client.request("kamin:workspace:get", vec![]) {
                    // ответ: {path|null} ИЛИ строка — берём обе формы
                    let path = ws_folder
                        .get("path")
                        .and_then(Value::as_str)
                        .or_else(|| ws_folder.as_str())
                        .map(String::from);
                    super::webview_owner::workspace(path.clone(), &tx);
                    let _ = tx.try_send(ShellEvent::Workspace(path));
                }
                // Contributed-вью: резолвить с РЕТРАЕМ — Bridge-VSIX может
                // зарегистрировать провайдер позже коннекта. Ошибка запроса
                // до регистрации оставляет вью доступным для повтора.
                eprintln!("[t+{:.1}s] ws connected", t0().elapsed().as_secs_f32());
                super::webview_resolve::retry(client, generation);
                request_status(tx.clone());
            }
            Err(e) => {
                eprintln!("ws connect failed: {e}");
                std::thread::sleep(Duration::from_millis(kamin_ws::RETRY_DELAY_MS));
                if let Some(next) = rebind::retry_target(state.snapshot(), &endpoint) {
                    connect_ws(next, tx, state);
                }
            }
        }
    });
}

#[cfg(test)]
fn trace(event: std::fmt::Arguments<'_>) {
    super::workspace_test_trace::record(event);
}
