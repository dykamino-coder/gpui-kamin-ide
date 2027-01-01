//! Команды probe по группам: осмотр, ввод, приложенческие

pub mod accept;
pub mod app;
pub(crate) mod folders;
pub mod input;
pub mod inspect;
pub mod lifecycle;
mod web_pointer;

/// Ответ команды, которая удалась или назвала причину.
#[cfg(windows)]
fn outcome(result: Result<(), String>) -> serde_json::Value {
    match result {
        Ok(()) => serde_json::json!({"ok": true}),
        Err(e) => serde_json::json!({"ok": false, "err": e}),
    }
}
