//! Фоновый сбор счётчиков статус-бара.

use crate::events::CzEvent;
pub use crate::events::ShellEvent;
use crate::events::StyleEvent;
use crate::host::connect::register_dynamic_webview;
use crate::host::customize_manifests::customize_pages_from_manifests;
use crate::host::customize_snapshot::customize_pages_from;
use crate::host_link::client;
use crate::theme::catalog::{IconPack, Theme};
use serde_json::Value;
use smol::channel::Sender;

/// The themes or icon sets of the registry: id, name, extension and file of each.
fn style_list<T>(registry: &Value, key: &str, make: impl Fn(&Value, [String; 4]) -> T) -> Vec<T> {
    let list = registry.get(key).and_then(Value::as_array);
    (list.into_iter().flatten())
        .filter_map(|one| {
            let text = |key: &str| one.get(key)?.as_str().map(String::from);
            let from = text("from").unwrap_or_default();
            Some(make(
                one,
                [text("id")?, text("label")?, from, text("path")?],
            ))
        })
        .collect()
}

/// Фоновый сбор счётчиков статус-бара (extensions:list + registry:snapshot).
pub fn request_status(tx: Sender<ShellEvent>) {
    let Some(refresh) = super::status_refresh::PendingRefresh::claim(&tx) else {
        return;
    };
    // Publish built-in navigation immediately, before the host snapshot.
    let manifest_pages = customize_pages_from_manifests();
    if !manifest_pages.is_empty() {
        let _ = tx.try_send(ShellEvent::Cz(CzEvent::CustomizePages(manifest_pages)));
    }
    std::thread::spawn(move || {
        refresh.wait();
        if tx.is_closed() {
            return;
        }
        let Some(client) = client() else { return };
        let mut counts = crate::ui::status_bar::StatusCounts::default();
        if let Ok(exts) = client.request("kamin:extensions:list", vec![])
            && let Some(arr) = exts.as_array()
        {
            counts.ext_active = arr
                .iter()
                .filter(|e| e.get("active").and_then(Value::as_bool).unwrap_or(false))
                .count();
            counts.ext_failed = arr
                .iter()
                .filter(|e| e.get("activationError").is_some_and(|v| !v.is_null()))
                .count();
            counts.ext_disabled = arr
                .iter()
                .filter(|e| !e.get("enabled").and_then(Value::as_bool).unwrap_or(true))
                .count();
        }
        if let Ok(snap) = client.request("kamin:registry:snapshot", vec![]) {
            // Contributed Customize-страницы уже отданы ИЗ МАНИФЕСТОВ до этого
            // потока (см. начало `request_status`). Снапшот их лишь уточняет —
            // и БЕЗ цикла перезапросов: `kamin:registry:snapshot` на холодном
            // старте не отвечает вовсе, а сорок висящих запросов занимали
            // очередь хоста, из-за чего resolve страницы ждал 10.8 с (замер).
            {
                let pages = customize_pages_from(&snap);
                if !pages.is_empty() {
                    let _ = tx.try_send(ShellEvent::Cz(CzEvent::CustomizePages(pages)));
                }
            }
            counts.cmd_count = snap
                .get("commands")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            // Contributed explorer/context: (command, label, group, when)
            let titles: std::collections::HashMap<String, String> = snap
                .get("commands")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| {
                            Some((
                                c.get("id").and_then(Value::as_str)?.to_string(),
                                c.get("title").and_then(Value::as_str)?.to_string(),
                            ))
                        })
                        .collect()
                })
                .unwrap_or_default();
            let items: Vec<crate::ui::file_menu::ContribMenuItem> = snap
                .get("menus")
                .and_then(|m| m.get("explorer/context"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| {
                            let command = m.get("command").and_then(Value::as_str)?.to_string();
                            Some(crate::ui::file_menu::ContribMenuItem {
                                label: titles
                                    .get(&command)
                                    .cloned()
                                    .unwrap_or_else(|| command.clone()),
                                command,
                                group: m
                                    .get("group")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string(),
                                when: m
                                    .get("when")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string(),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::ExplorerMenuItems(items)));
            let _ = tx.try_send(ShellEvent::Style(StyleEvent::Themes(style_list(
                &snap,
                "themes",
                |t, [id, name, from, path]| Theme {
                    id,
                    name,
                    from,
                    path,
                    // A light theme of high contrast is a light one.
                    dark: !matches!(t["uiTheme"].as_str(), Some("vs" | "hc-light")),
                },
            ))));
            let packs = style_list(&snap, "iconThemes", |_, [id, name, from, path]| IconPack {
                id,
                name,
                from,
                path,
            });
            // Contributed тулы: view-контейнеры activitybar/auxiliarybar +
            // первое вью контейнера (тело-вебвью)
            let dyn_tools: Vec<crate::activity::DynTool> = snap
                .get("viewContainers")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| {
                            let loc = c.get("location").and_then(Value::as_str)?;
                            if loc != "activitybar" && loc != "auxiliarybar" {
                                return None;
                            }
                            let cid = c.get("id").and_then(Value::as_str)?;
                            // ВСЕ вью контейнера, в порядке манифеста:
                            // тело панели рисует их стопкой
                            let mut views: Vec<crate::activity::DynView> = snap
                                .get("views")
                                .and_then(Value::as_array)
                                .map(|vs| {
                                    vs.iter()
                                        .filter(|v| {
                                            v.get("containerId").and_then(Value::as_str)
                                                == Some(cid)
                                        })
                                        .filter_map(|v| {
                                            Some(crate::activity::DynView {
                                                id: v
                                                    .get("id")
                                                    .and_then(Value::as_str)?
                                                    .to_string(),
                                                name: v
                                                    .get("name")
                                                    .and_then(Value::as_str)
                                                    .unwrap_or("")
                                                    .to_string(),
                                                webview: v.get("type").and_then(Value::as_str)
                                                    == Some("webview"),
                                                own_head: v.get("head").and_then(Value::as_str)
                                                    == Some("page"),
                                            })
                                        })
                                        .collect()
                                })
                                .unwrap_or_default();
                            let one = views.len() == 1;
                            for view in &mut views {
                                view.own_head &= one && view.webview;
                            }
                            Some(crate::activity::DynTool {
                                id: cid.to_string(),
                                label: c
                                    .get("title")
                                    .and_then(Value::as_str)
                                    .unwrap_or(cid)
                                    .to_string(),
                                icon: c
                                    .get("icon")
                                    .and_then(Value::as_str)
                                    .unwrap_or("extensions")
                                    .to_string(),
                                location: loc.to_string(),
                                views,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            for v in dyn_tools.iter().flat_map(|t| &t.views) {
                // tree-вью не резолвятся как вебвью — иначе панель ждёт html,
                // которого провайдер никогда не пришлёт
                if v.webview {
                    register_dynamic_webview(&v.id);
                    // ДОРЕЗОЛВ сразу: snapshot приходит ПОЗЖЕ registry:update,
                    // чей resolve-цикл этих id ещё не знал. Без этого contributed
                    // aux-панель (Agents/Todos/Tools) оставалась без attach у
                    // расширения — html жил из дискового кэша, а сообщения ей
                    // никогда не шли («панель агентов пустая», прод + стенд).
                    // The shared request guard also covers in-flight resolves.
                    crate::host::connect::resolve_webview(v.id.clone());
                }
            }
            crate::activity::set_dyn_tools(dyn_tools);
            // Нотификация ПОСЛЕ set_dyn_tools: этот event будит рендер,
            // который уже видит заполненный динреестр тулов
            let _ = tx.try_send(ShellEvent::Style(StyleEvent::IconPacks(packs)));

            let keys: Vec<(String, String, String)> = snap
                .get("keybindings")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|k| {
                            Some((
                                k.get("key").and_then(Value::as_str)?.to_string(),
                                k.get("command").and_then(Value::as_str)?.to_string(),
                                k.get("when")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string(),
                            ))
                        })
                        .collect()
                })
                .unwrap_or_default();
            let _ = tx.try_send(crate::host::requests_search::palette_gate(&snap));
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::KeybindingsList(keys)));
        }
        let _ = tx.try_send(ShellEvent::Cz(CzEvent::StatusCounts(counts)));
        // Contributed statusbar items + Problems-снапшот (диаг-дельты
        // приходят потом через kamin:diag:set)
        if let Ok(items) = client.request("kamin:statusBar:snapshot", vec![]) {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::StatusBarSnapshot(items)));
        }
        if let Ok(diags) = client.request("kamin:diag:snapshot", vec![]) {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::DiagSnapshot(diags)));
        }
    });
}
