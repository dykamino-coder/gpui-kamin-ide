//! RPC без возвращаемого значения: единый журнал ошибок и порядок завершения.

use crate::events::CzEvent;
use crate::host_link::{self, ShellEvent};
use serde_json::Value;
use smol::channel::Sender;

fn session_failure(method: &str) -> &'static str {
    match method {
        "kamin:sessions:setPinned" => {
            "Could not change the session pin. Its previous setting was restored."
        }
        "kamin:sessions:deactivate" => "Could not close the session. It is still open.",
        "kamin:sessions:delete" => "Could not delete the session. It is still in the list.",
        "kamin:sessions:deleteProject" => "Could not remove the project. It is still in the list.",
        "kamin:sessions:rename" => "Could not rename the session. Its name is unchanged.",
        "kamin:sessions:reorder" => {
            "Could not save the new session order. Try again when connected."
        }
        "kamin:sessions:setColor" => {
            "Could not change the session color. The previous color was kept."
        }
        "kamin:sessions:newSession"
        | "kamin:sessions:newNoFolderSession"
        | "kamin:sessions:newSessionInFolder" => {
            "Could not create the session. Try again when connected."
        }
        _ => "Could not save the session settings. Try again when connected.",
    }
}

fn report(method: &str, result: Result<Value, String>, tx: Option<&Sender<ShellEvent>>) {
    if let Err(error) = result {
        let message = format!("host RPC {method} failed: {error}");
        eprintln!("{message}");
        if let Some(tx) = tx {
            if method.starts_with("kamin:sessions:") {
                toast(tx, "error", session_failure(method).into());
            }
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::SystemLog(
                "error",
                "host RPC".into(),
                message,
            )));
        }
    }
}

/// Блокирующий запрос для уже запущенного рабочего потока.
pub(crate) fn request_on(client: &kamin_ws::WsClient, method: &str, args: Vec<Value>) {
    report(
        method,
        client.request(method, args),
        host_link::event_tx().as_ref(),
    );
}

fn ask(method: &str, args: Vec<Value>) -> Result<Value, String> {
    host_link::client()
        .ok_or_else(|| "host is not connected".to_string())
        .and_then(|client| client.request(method, args))
}

/// Блокирующий запрос по действию человека: отказ виден на экране, с причиной.
pub(crate) fn request_shown(
    method: &str,
    args: Vec<Value>,
    tx: &Sender<ShellEvent>,
    failed: &str,
) -> bool {
    let result = ask(method, args);
    let refusal = result.as_ref().err().map(|e| format!("{failed}: {e}"));
    report(method, result, Some(tx));
    let Some(message) = refusal else { return true };
    toast(tx, "error", message);
    false
}

pub(crate) fn toast(tx: &Sender<ShellEvent>, severity: &str, message: String) {
    let _ = tx.try_send(ShellEvent::Toast(crate::ui::toasts::Toast {
        id: "host-action".into(),
        severity: severity.into(),
        title: None,
        message,
        actions: Vec::new(),
        duration_ms: None,
        sticky: false,
    }));
}

fn request(method: &str, args: Vec<Value>, tx: Option<&Sender<ShellEvent>>) {
    report(method, ask(method, args), tx);
}

/// Закрытие меню следует за ответом, включая ошибочный ответ хоста.
pub(crate) fn fire_then(
    method: &'static str,
    args: Vec<Value>,
    tx: Sender<ShellEvent>,
    completion: Option<Box<ShellEvent>>,
    seq: u64,
) {
    std::thread::spawn(move || {
        let id = args.first().and_then(Value::as_str).map(str::to_owned);
        let result = ask(method, args);
        if result.is_err()
            && method.starts_with("kamin:sessions:")
            && let Some(id) = id
        {
            let _ = tx.try_send(ShellEvent::SessionMutationFailed(method, id, seq));
        }
        report(method, result, Some(&tx));
        if let Some(event) = completion {
            let _ = tx.try_send(*event);
        }
    });
}

pub(crate) fn fire(method: &'static str, args: Vec<Value>) {
    std::thread::spawn(move || request(method, args, host_link::event_tx().as_ref()));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_link::{self, ShellEvent};
    use kamin_ws::{RpcFrame, WsClient};
    use serde_json::{Value, json};
    use std::sync::{Arc, mpsc};
    use std::time::Duration;

    #[test]
    fn menu_completion_follows_a_failed_rpc_response() {
        let _serial = super::super::view_resolution::serial_test();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (received_tx, received) = mpsc::channel();
        let (reply_tx, reply) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut ws = tungstenite::accept(stream).unwrap();
            let text = ws.read().unwrap().into_text().unwrap();
            let RpcFrame::Req { id, method, params } = serde_json::from_str(&text).unwrap() else {
                panic!("expected an RPC request");
            };
            received_tx.send((method, params)).unwrap();
            reply.recv_timeout(Duration::from_secs(5)).unwrap();
            ws.send(tungstenite::Message::text(
                serde_json::to_string(&RpcFrame::Res {
                    id,
                    ok: false,
                    value: None,
                    error: Some("fixture host failure".into()),
                })
                .unwrap(),
            ))
            .unwrap();
            // Оставляем соединение живым до явного disconnect клиента.
            let _ = ws.read();
        });
        let client = Arc::new(
            WsClient::connect(
                port,
                "rpc-completion-test",
                Arc::new(|_, _| {}),
                Arc::new(|_, _, _| kamin_ws::HostReply::Now(Ok(Value::Null))),
                Arc::new(|| {}),
            )
            .unwrap(),
        );
        let previous = host_link::client_slot()
            .lock()
            .unwrap()
            .replace((u64::MAX, client.clone()));
        let (tx, rx) = smol::channel::unbounded();
        fire_then(
            "fixture:menu",
            vec![json!("session")],
            tx,
            Some(Box::new(ShellEvent::CloseSessionMenu)),
            0,
        );
        assert_eq!(
            received.recv_timeout(Duration::from_secs(5)).unwrap(),
            ("fixture:menu".into(), vec![json!("session")])
        );
        assert!(rx.try_recv().is_err(), "menu must wait for the response");
        reply_tx.send(()).unwrap();
        let event = smol::block_on(smol::future::race(async { rx.recv().await.ok() }, async {
            smol::Timer::after(Duration::from_secs(5)).await;
            None
        }));
        let completion =
            smol::block_on(smol::future::race(async { rx.recv().await.ok() }, async {
                smol::Timer::after(Duration::from_secs(5)).await;
                None
            }));
        *host_link::client_slot().lock().unwrap() = previous;
        client.disconnect();
        server.join().unwrap();
        assert!(matches!(event,
            Some(ShellEvent::Cz(crate::events::CzEvent::SystemLog("error", source, message)))
            if source == "host RPC" && message.contains("fixture:menu") && message.contains("fixture host failure")
        ));
        assert!(matches!(completion, Some(ShellEvent::CloseSessionMenu)));
        assert!(rx.try_recv().is_err(), "completion must be sent once");
    }
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    #[test]
    fn failure_is_visible_outside_diagnostic_log() {
        let (tx, rx) = smol::channel::unbounded();
        report(
            "kamin:sessions:deactivate",
            Err("STORE_UNAVAILABLE".into()),
            Some(&tx),
        );
        assert!(std::iter::from_fn(|| rx.try_recv().ok()).any(
            |ev| matches!(ev,ShellEvent::Toast(t) if t.message.contains("still open") && !t.message.contains("STORE_UNAVAILABLE"))
        ));
    }
}
