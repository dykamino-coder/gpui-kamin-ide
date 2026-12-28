//! Host requests for this connection. Dialogs and editor operations reply later.
use super::*;

pub(super) fn handler(req_tx: Sender<ShellEvent>, generation: u64) -> kamin_ws::HostRequestHandler {
    Arc::new(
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
                if let Some(data) = params.get(3).and_then(|o| o.get("workspaceEdit")) {
                    let ticket = deferred::defer(generation, req_id);
                    let modal = crate::ui::modal::workspace::Question::modal(data, ticket);
                    if !modal.is_some_and(|m| req_tx.try_send(ShellEvent::OpenModal(m)).is_ok()) {
                        deferred::reply(ticket, Value::Null);
                    }
                    return kamin_ws::HostReply::Later;
                }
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
                let target = params.first().and_then(Value::as_str);
                kamin_ws::HostReply::Now(Ok(crate::os_open::external_answer(target)))
            }
            "shell.revealPath" => {
                let path = params.first().and_then(Value::as_str).map(String::from);
                let ticket = deferred::defer(generation, req_id);
                std::thread::spawn(move || {
                    deferred::reply(ticket, crate::os_open::reveal_answer(path.as_deref()));
                });
                kamin_ws::HostReply::Later
            }
            other => documents::request(&req_tx, generation, req_id, other, params),
        },
    )
}
