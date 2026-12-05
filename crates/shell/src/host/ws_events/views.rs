//! Реестр расширений и вебвью: HTML, доставка сообщений.
//!
//! Ветки перенесены дословно из `connect_ws` (`plan/100-refactor-250.md`).

use crate::host::events::CzEvent;
use serde_json::Value;
use smol::channel::Sender;

use crate::host::connect::{KNOWN_WEBVIEWS, dynamic_webviews, request_view};
use crate::host::status::request_status;
use crate::host_link::{ShellEvent, client, view_resolution};

/// Имя параметра `on_event_tx` сохранено из замыкания: тела веток
/// перенесены дословно. `true` — канал обработан здесь.
pub(crate) fn handle(on_event_tx: &Sender<ShellEvent>, channel: &str, payload: &Value) -> bool {
    match channel {
        // The new child has no providers/views from the previous generation.
        "kamin:exthost:respawned" => {
            crate::host::webview_page::reset_editors();
            view_resolution().lock().unwrap().reset();
            request_status(on_event_tx.clone());
            // Модели событие тоже нужно: у нового ребёнка пустые зеркала
            // документов и редакторов, и повторный посев делает она — там
            // лежат открытые табы с их текстом (BR-04).
            let _ = on_event_tx.try_send(ShellEvent::HostEvent(channel.into(), payload.clone()));
            // Резолвим сразу, а не ждём `kamin:registry:update`: тот приходит
            // от активации расширений, а после перезапуска ребёнка встроенные
            // вью обязаны вернуться независимо от того, активировалось ли
            // хоть одно contributed-расширение.
            std::thread::spawn(|| {
                if let Some(client) = client() {
                    crate::host::webview_state::restore_panels(&client);
                    let dynamic: Vec<String> =
                        dynamic_webviews().lock().unwrap().iter().cloned().collect();
                    let ids = KNOWN_WEBVIEWS
                        .iter()
                        .map(|s| (*s).to_string())
                        .chain(dynamic);
                    for id in ids {
                        request_view(&client, &id);
                    }
                }
            });
        }
        "kamin:registry:update" | "kamin:extensions:changed" => {
            // Хост присылает САМ СПИСОК вместе с событием — берём его
            // напрямую, без ответного RPC (он шёл 12-13 с, и «4 active»
            // появлялось через 35 с при активации меньше секунды).
            if let Some(arr) = payload.get("list").and_then(Value::as_array) {
                let items: Vec<crate::ui::extensions_panel::ExtDesc> = arr
                    .iter()
                    .filter_map(crate::ui::extensions_panel::ExtDesc::from_value)
                    .collect();
                let counts = crate::ui::status_bar::StatusCounts {
                    ext_active: items.iter().filter(|e| e.active).count(),
                    ext_failed: items.iter().filter(|e| e.activation_error).count(),
                    ext_disabled: items.iter().filter(|e| !e.enabled).count(),
                    ..Default::default()
                };
                let _ = on_event_tx.try_send(ShellEvent::Cz(CzEvent::ExtensionsLoaded(items)));
                let _ = on_event_tx.try_send(ShellEvent::Cz(CzEvent::StatusCounts(counts)));
            }
            request_status(on_event_tx.clone());
            std::thread::spawn(|| {
                if let Some(client) = client() {
                    // Встроенные + contributed: страницы Customize тоже
                    // теряли resolve, если активация обогнала первый.
                    // Claim before RPC, not on HTML: registry bursts must not
                    // retransmit cached multi-megabyte HTML while resolve runs.
                    let dynamic: Vec<String> =
                        dynamic_webviews().lock().unwrap().iter().cloned().collect();
                    let ids = KNOWN_WEBVIEWS
                        .iter()
                        .map(|s| (*s).to_string())
                        .chain(dynamic);
                    for id in ids {
                        request_view(&client, &id);
                    }
                }
            });
        }
        channel if crate::host::webview_editor::handle(on_event_tx, channel, payload) => {}
        "kamin:webviewView:options" => {
            if let Some(owner) = crate::host::webview_owner::identity(payload, true) {
                let roots = payload["localResourceRoots"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(String::from)
                            .collect()
                    })
                    .unwrap_or_default();
                crate::host::webview_page::grant(&owner, roots);
            }
        }
        "kamin:webview:post" => crate::host::webview_delivery::route(payload),
        // Тост от хоста (showInformationMessage/…)
        _ => return false,
    }
    true
}

#[cfg(test)]
mod respawn_tests {
    //! BR-04: после перезапуска ребёнка extension-host отметки «вью уже
    //! резолвнуто» обязаны сниматься, иначе фильтр в ветке реестра навсегда
    //! пропускает эти вью и панели остаются пустыми до полного перезапуска
    //! приложения.
    //!
    //! Проверки идут ОДНИМ тестом: набор отметок глобальный, и параллельные
    //! тесты чистили бы состояние друг друга.

    use crate::host_link::view_resolution;

    #[test]
    fn respawn_снимает_отметки_резолва_и_чужой_канал_нет() {
        let _serial = crate::host::view_resolution::serial_test();
        let (tx, _rx) = smol::channel::unbounded();

        view_resolution()
            .lock()
            .unwrap()
            .accept_html("kamin.chat", "chat");
        let other = super::handle(&tx, "kamin:unrelated:event", &serde_json::Value::Null);
        assert!(!other, "чужой канал не должен считаться обработанным");
        assert!(
            !view_resolution()
                .lock()
                .unwrap()
                .accept_html("kamin.chat", "chat"),
            "отметки чужим каналом сниматься не должны",
        );

        view_resolution()
            .lock()
            .unwrap()
            .accept_html("kamin.console", "console");
        let handled = super::handle(&tx, "kamin:exthost:respawned", &serde_json::Value::Null);
        assert!(handled, "канал перезапуска обязан обрабатываться здесь");
        assert!(
            view_resolution()
                .lock()
                .unwrap()
                .accept_html("kamin.chat", "chat"),
            "отметки резолва не сняты: вью не вернутся до перезапуска приложения",
        );

        // Модель тоже обязана узнать о перезапуске: у нового ребёнка пустое
        // зеркало документов, и засеять его может только она — разбор канала
        // об открытых табах не знает (BR-04).
        let mut forwarded = false;
        while let Ok(event) = _rx.try_recv() {
            if let crate::host_link::ShellEvent::HostEvent(channel, _) = event
                && channel == "kamin:exthost:respawned"
            {
                forwarded = true;
            }
        }
        assert!(
            forwarded,
            "событие перезапуска не дошло до модели: документы не засеются заново",
        );
        crate::host::webview_owner::workspace(Some("respawn-test".into()), &tx);
        let html = serde_json::json!({ "id": "claudeBridgeChat", "extensionId":"respawn.owner", "project":"respawn-test", "provider": "test", "generation": "respawn-test", "revision": 1, "html": "<p>first</p>" });
        crate::host::webview_html::handle(&tx, "kamin:webviewView:identity", &html);
        crate::host::webview_html::handle(&tx, "kamin:webviewView:html", &html);
        crate::host::webview_html::handle(&tx, "kamin:webviewView:html", &html);
        let delivered = std::iter::from_fn(|| _rx.try_recv().ok())
            .filter(|event| {
                matches!(
                    event,
                    crate::host_link::ShellEvent::Term(
                        crate::host::events::TermEvent::WebviewHtml(_, _)
                    )
                )
            })
            .count();
        assert_eq!(delivered, 1, "identical HTML must reach the UI only once");
    }
}
