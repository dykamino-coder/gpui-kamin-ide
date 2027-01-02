//! Удаление сохранённой беседы из KaminIDE: только через Bridge-команду.
//!
//! Беседа удаляется на сервере Bridge (`claude-bridge.deleteSession`), и
//! лишь подтверждённое сервером удаление убирает её из списка. Любой иной
//! исход (отказ, пустой ответ старого хоста, ошибка связи, таймаут) оставляет
//! беседу на месте и говорит пользователю, что удаление не подтверждено:
//! локальное удаление в обход сервера показало бы «удалено», пока сервер
//! хранит историю.
//!
//! Сессия без беседы Bridge (нет `metadata.bridge.conversationId`) на
//! сервере ничего не хранит: если команды нет (расширение Bridge выключено
//! или не установлено), она удаляется только из KaminIDE.

use crate::host_link::{self, ShellEvent};
use crate::ui::toasts::Toast;
use kamin_model::SessionsSnapshot;

const COMMAND: &str = "claude-bridge.deleteSession";
const LOCAL_DELETE: &str = "kamin:sessions:delete";
const NOT_DELETED: &str = "The conversation was not deleted.";

/// Беседа Bridge этой сессии по её метаданным в снимке сессий.
pub(crate) fn has_bridge_conversation(sessions: Option<&SessionsSnapshot>, id: &str) -> bool {
    sessions
        .and_then(|snap| snap.sessions.iter().find(|s| s.id == id))
        .and_then(|s| s.metadata.as_ref())
        .and_then(|m| m.get("bridge"))
        .and_then(|b| b.get("conversationId"))
        .and_then(|c| c.as_str())
        .is_some_and(|c| !c.is_empty())
}

/// Ask Bridge to delete the conversation; report anything but a confirmed
/// deletion. Blocking: call off the UI thread.
pub(crate) fn delete_session(
    id: &str,
    bridge_conversation: bool,
    tx: &smol::channel::Sender<ShellEvent>,
) {
    let Some(client) = host_link::client() else {
        let _ = tx.try_send(ShellEvent::Toast(failure(
            "KaminADE host is not connected; the conversation was not deleted.".into(),
        )));
        return;
    };
    let mut result = client.request(
        "kamin:command:execute",
        vec![serde_json::json!(COMMAND), serde_json::json!(id)],
    );
    if command_missing(&result) {
        result = if bridge_conversation {
            Ok(serde_json::json!({
                "ok": false,
                "error": "Bridge is not running, and this conversation has history on the Bridge server; enable Bridge to delete it.",
            }))
        } else {
            // Ничего на сервере нет: удаление только из списка KaminIDE.
            client
                .request(
                    LOCAL_DELETE,
                    vec![serde_json::json!(id), serde_json::json!("ack")],
                )
                .map(|_| serde_json::json!({ "ok": true }))
        };
    }
    if let Some(toast) = failure_toast(&result) {
        let _ = tx.try_send(ShellEvent::Toast(toast));
    }
}

/// Команды нет: расширение Bridge выключено или не установлено
/// (`registry.ts`: `command "<id>" not found`).
fn command_missing(result: &Result<serde_json::Value, String>) -> bool {
    matches!(result, Err(error) if error.contains(&format!("command \"{COMMAND}\" not found")))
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
    Some(failure(message))
}

fn failure(message: String) -> Toast {
    Toast {
        id: "session-delete-failed".into(),
        severity: "error".into(),
        title: Some("Conversation not deleted".into()),
        message,
        ..Default::default()
    }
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
    fn only_a_missing_bridge_command_allows_a_local_deletion() {
        let missing = Err(format!("KaminIDE: command \"{COMMAND}\" not found"));
        assert!(command_missing(&missing));
        assert!(!command_missing(&Err(
            "request timeout: kamin:command:execute".into()
        )));
        assert!(!command_missing(&Ok(json!({ "ok": false }))));
    }

    #[test]
    fn a_bridge_conversation_is_read_from_the_session_metadata() {
        let session = |id: &str, metadata: serde_json::Value| json!({ "id": id, "name": id, "projectId": "p", "lastOpened": 0.0, "createdAt": 0.0, "metadata": metadata });
        let snap: SessionsSnapshot = serde_json::from_value(json!({
            "projects": [],
            "activeSessionId": null,
            "sessions": [
                session("with", json!({ "bridge": { "conversationId": "conv" } })),
                session("without", json!({ "bridge": {} })),
                session("plain", json!(null)),
            ]
        }))
        .unwrap();
        assert!(has_bridge_conversation(Some(&snap), "with"));
        assert!(!has_bridge_conversation(Some(&snap), "without"));
        assert!(!has_bridge_conversation(Some(&snap), "plain"));
        assert!(!has_bridge_conversation(None, "with"));
    }

    #[test]
    fn a_failed_request_keeps_the_conversation() {
        let toast = failure_toast(&Err("request timeout: kamin:command:execute".into())).unwrap();
        assert!(toast.message.contains("request timeout"));
        assert!(toast.message.contains("kept"));
    }
}
