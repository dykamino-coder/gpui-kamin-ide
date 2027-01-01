//! Ввод: клик, драг, ховер, скролл, набор текста, клавиши.

#[cfg(windows)]
use crate::events::TermEvent;
use serde_json::{Value, json};

/// `None` — команда не из этой группы.
pub(crate) fn handle_input(cmd: &str, req: &Value) -> Option<Value> {
    Some(match cmd {
        "click" | "drag" | "draghold" | "dragrelease" | "hover" | "key" | "maximize" | "scroll"
        | "type" | "wvjs" => {
            #[cfg(windows)]
            {
                super::outcome(window_input(cmd, req))
            }
            #[cfg(not(windows))]
            {
                json!({"ok": false, "err": "windows only"})
            }
        }
        "webmouse" => super::web_pointer::handle(req),
        // {"cmd":"weburl","id":"browser","url":"..."} — открыть адрес в вью.
        // Нужна стендам: без неё страницу для проверки не подсунуть.
        "weburl" => {
            let id = req.get("id").and_then(Value::as_str).unwrap_or("browser");
            let url = req.get("url").and_then(Value::as_str).unwrap_or("");
            if url.is_empty() {
                json!({"ok": false, "err": "нет адреса"})
            } else {
                crate::web::navigate(id, url);
                json!({"ok": true})
            }
        }
        // {"cmd":"webcompose","id":"chat","text":"に"} — составной ввод;
        // "commit":true вставляет текст.
        "webcompose" => {
            let field = |key: &str| req.get(key).and_then(Value::as_str).unwrap_or("");
            if req.get("commit").and_then(Value::as_bool) == Some(true) {
                crate::web::ime::commit(field("id"), field("text"));
            } else if req.get("text").is_some() {
                crate::web::ime::compose(field("id"), field("text"), None);
            }
            let (editable, caret) = crate::web::ime::probe_state(field("id"));
            json!({"ok": true, "editable": editable, "caret": caret})
        }
        // {"cmd":"webkey","id":"browser","key":"a","char":"a","ctrl":false}
        // keyCode (1..255) задаёт физический VK независимо от раскладки ОС.
        // — клавиша прямо в CEF-вью (нажатие+отпускание). Нужна стендам:
        // probe не умеет доставлять клавиши через gpui (см. память).
        "webkey" => {
            let id = req.get("id").and_then(Value::as_str).unwrap_or("browser");
            let key = req.get("key").and_then(Value::as_str).unwrap_or("");
            let ch = req.get("char").and_then(Value::as_str);
            let flag = |name: &str| req.get(name).and_then(Value::as_bool).unwrap_or(false);
            if let Some(code) = req.get("keyCode") {
                match code.as_u64().filter(|code| (1..=255).contains(code)) {
                    Some(code) => {
                        crate::web::probe_key_code(
                            id,
                            code as i32,
                            ch,
                            flag("ctrl"),
                            flag("shift"),
                            flag("alt"),
                        );
                        json!({"ok": true, "delivery": "cef-host", "keyCode": code})
                    }
                    None => json!({"ok": false, "err": "keyCode must be 1..255"}),
                }
            } else if key.is_empty() {
                json!({"ok": false, "err": "нет клавиши"})
            } else {
                crate::web::probe_key(id, key, ch, flag("ctrl"), flag("shift"), flag("alt"));
                json!({"ok": true})
            }
        }
        // {"cmd":"opendialog"} — нативный open-диалог (тест rfd-пути
        // shell.showOpenDialog): результат в stdout, окно закрывает стенд.
        "opendialog" => {
            std::thread::spawn(|| {
                let opts = serde_json::json!({"title": "probe open dialog"});
                let reply = crate::host::dialogs::show_open_dialog(&opts);
                println!("[probe] opendialog ответ: {reply}");
            });
            json!({"ok": true})
        }
        // {"cmd":"webfocus","id":"browser"} — фокус клавиатуры в вью.
        "webfocus" => {
            let id = req.get("id").and_then(Value::as_str).unwrap_or("browser");
            crate::web::probe_focus(id);
            json!({"ok": true})
        }
        _ => return None,
    })
}

/// Ввод прямо в окно программы.
#[cfg(windows)]
fn window_input(cmd: &str, req: &Value) -> Result<(), String> {
    use crate::probe::input;
    let number = |key: &str| req.get(key).and_then(Value::as_f64).unwrap_or(0.0) as f32;
    let text = |key: &str| req.get(key).and_then(Value::as_str).unwrap_or("");
    let point = |key: &str| -> Option<(f32, f32)> {
        let at = req.get(key)?.as_array()?;
        Some((at.first()?.as_f64()? as f32, at.get(1)?.as_f64()? as f32))
    };
    let (x, y) = (number("x"), number("y"));
    // "target":"overlay" — ввод в overlay-окно (меню/модалки)
    let overlay = text("target") == "overlay";
    match cmd {
        // {"cmd":"click","x":..,"y":..,"button":"right"} — лог. px client-области
        "click" if text("button") == "right" => input::right_click(x, y),
        "click" => input::click(x, y),
        // {"cmd":"hover","x":..,"y":..} — WM_MOUSEMOVE без клика
        "hover" => input::hover(x, y),
        // {"cmd":"scroll","x":..,"y":..,"lines":-5} — колесо (минус = вниз)
        "scroll" => {
            let lines = req.get("lines").and_then(Value::as_i64).unwrap_or(-3);
            input::scroll(x, y, lines as i32)
        }
        // {"cmd":"drag","from":[x,y],"to":[x,y]}
        "drag" => match (point("from"), point("to")) {
            (Some((x1, y1)), Some((x2, y2))) => input::drag_to(x1, y1, x2, y2),
            _ => Err("need from:[x,y] to:[x,y]".into()),
        },
        // {"cmd":"draghold","from":[x,y],"to":[x,y]} — вести и НЕ отпускать;
        // {"cmd":"dragrelease","at":[x,y]} — отпустить. Нужны стендам, чтобы
        // снимать кадр в процессе перетаскивания.
        "draghold" => {
            let ((x1, y1), (x2, y2)) = (
                point("from").unwrap_or_default(),
                point("to").unwrap_or_default(),
            );
            input::drag_hold(x1, y1, x2, y2)
        }
        "dragrelease" => {
            let (x, y) = point("at").unwrap_or_default();
            input::drag_release(x, y)
        }
        // {"cmd":"type","text":"..."} — WM_CHAR в сфокусированный инпут
        "type" => input::type_text_to(overlay, text("text")),
        // {"cmd":"key","name":"enter","repeat":1}
        "key" => {
            let repeat = req.get("repeat").and_then(Value::as_u64).unwrap_or(1);
            input::press_key_to(overlay, text("name"), repeat as u32)
        }
        // {"cmd":"maximize"} — развернуть/восстановить главное окно (стенд
        // подстройки контента под большой прыжок размера).
        "maximize" => {
            crate::overlay::toggle_main_maximize();
            Ok(())
        }
        // {"cmd":"wvjs","id":"claudeBridgeChat","js":"..."} — выполнить JS в
        // composition-вью (диагностика страниц). COM STA: только на UI-потоке,
        // напрямую из TCP-потока ExecuteScript молча теряется.
        "wvjs" => {
            let id = req.get("id").and_then(Value::as_str).unwrap_or("browser");
            let tx = crate::host_link::event_tx().ok_or("no event channel")?;
            let run = TermEvent::WvJs(id.to_string(), text("js").to_string());
            let _ = tx.try_send(crate::host_link::ShellEvent::Term(run));
            Ok(())
        }
        _ => unreachable!("список команд выше"),
    }
}
