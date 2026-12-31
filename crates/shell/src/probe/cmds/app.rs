//! Приложенческие команды probe: single-instance форвард из второго запуска
//! («Open with KaminIDE» по уже работающему приложению) — открыть папку,
//! поднять окно.

use serde_json::{Value, json};

/// `None` — команда не из этой группы.
pub(crate) fn handle_app(cmd: &str, req: &Value) -> Option<Value> {
    match cmd {
        "openFolder" => {
            let Some(path) = req.get("path").and_then(|v| v.as_str()) else {
                return Some(json!({"ok": false, "err": "path required"}));
            };
            let path = path.to_string();
            // Тот же путь, что «New session» в папке из UI: host создаёт/
            // активирует сессию, workspace:changed прилетит штатно.
            super::folders::enqueue(path);
            focus_main_window();
            Some(json!({"ok": true}))
        }
        // A second start of the program: {"instance":…,"path":…}. The answer
        // does not wait for the window.
        "launch" => {
            let key = req.get("instance").and_then(Value::as_str);
            if !crate::win_integration::instance::takes(key) {
                return Some(json!({"ok": false, "err": "not this program"}));
            }
            if let Some(path) = req.get("path").and_then(Value::as_str) {
                super::folders::enqueue(path.to_string());
            }
            std::thread::spawn(focus_main_window);
            Some(json!({"ok": true, "instance": key}))
        }
        "focusWindow" => {
            focus_main_window();
            Some(json!({"ok": true}))
        }
        // {"cmd":"hostReq","method":"kamin:diag:memory","params":[...]} —
        // прокси произвольного host-запроса через аутентифицированный WS
        // шелла (стендам недоступен wsToken хоста). Loopback-only dev-канал.
        "hostReq" => {
            let Some(method) = req.get("method").and_then(|v| v.as_str()) else {
                return Some(json!({"ok": false, "err": "method required"}));
            };
            let params = req
                .get("params")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            Some(match crate::host_link::client() {
                Some(c) => match c.request(method, params) {
                    Ok(v) => json!({"ok": true, "result": v}),
                    Err(e) => json!({"ok": false, "err": e}),
                },
                None => json!({"ok": false, "err": "host not connected"}),
            })
        }
        _ => None,
    }
}

#[cfg(windows)]
use crate::startup::waiting::focus_main as focus_main_window;

#[cfg(not(windows))]
fn focus_main_window() {}
