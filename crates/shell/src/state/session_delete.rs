//! Удаление сохранённой беседы из KaminIDE: только через Bridge-команду.
//!
//! Беседа удаляется на сервере Bridge (`claude-bridge.deleteSession`), и
//! лишь подтверждённое сервером удаление убирает её из списка. Любой иной
//! исход (отказ, пустой ответ старого хоста, ошибка связи, таймаут) оставляет
//! беседу на месте и говорит пользователю, что удаление не подтверждено:
//! локальное удаление в обход сервера показало бы «удалено», пока сервер
//! хранит историю.

use crate::host_link::{self, ShellEvent};
use crate::ui::toasts::Toast;

const COMMAND: &str = "claude-bridge.deleteSession";
const NOT_DELETED: &str = "The conversation was not deleted.";

/// Ask Bridge to delete the conversation; report anything but a confirmed
/// deletion. Blocking: call off the UI thread.
pub(crate) fn delete_session(id: &str, tx: &smol::channel::Sender<ShellEvent>) {
    let result = match host_link::client() {
        Some(client) => client.request(
            "kamin:command:execute",
            vec![serde_json::json!(COMMAND), serde_json::json!(id)],
        ),
        None => Err("KaminIDE host is not connected".into()),
    };
    if let Some(toast) = failure_toast(&result) {
        let _ = tx.try_send(ShellEvent::Toast(toast));
    }
}

/// `None` only when Bridge confirmed the deletion (`{ ok: true }`).
fn failure_toast(result: &Result<serde_json::Value, String>) -> Option<Toast> {
    let message = match result {
        Ok(value) if value.get("ok").and_then(|v| v.as_bool()) == Some(true) => return None,
        Ok(value) => value
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or(NOT_DELETED)
            .to_string(),
        // Таймаут или разрыв: исход на сервере неизвестен — беседа остаётся,
        // пока сервер сам не подтвердит удаление (список обновится от него).
        Err(error) => {
            format!("{NOT_DELETED} Bridge did not confirm it ({error}); the conversation is kept.")
        }
    };
    Some(Toast {
        id: "session-delete-failed".into(),
        severity: "error".into(),
        title: Some("Conversation not deleted".into()),
        message,
        actions: Vec::new(),
        duration_ms: None,
        sticky: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_a_confirmed_deletion_is_silent() {
        assert!(failure_toast(&Ok(json!({ "ok": true }))).is_none());
    }

    #[test]
    fn a_refusal_shows_the_bridge_reason() {
        let toast =
            failure_toast(&Ok(json!({ "ok": false, "error": "engine kept its copy" }))).unwrap();
        assert_eq!(toast.message, "engine kept its copy");
        assert_eq!(toast.severity, "error");
    }

    #[test]
    fn an_unconfirmed_reply_is_not_a_deletion() {
        // An extension that predates the reply answers with nothing.
        for value in [json!(null), json!({}), json!({ "ok": "yes" })] {
            assert_eq!(failure_toast(&Ok(value)).unwrap().message, NOT_DELETED);
        }
    }

    #[test]
    fn a_failed_request_keeps_the_conversation() {
        let toast = failure_toast(&Err("request timeout: kamin:command:execute".into())).unwrap();
        assert!(toast.message.contains("request timeout"));
        assert!(toast.message.contains("kept"));
    }
}
