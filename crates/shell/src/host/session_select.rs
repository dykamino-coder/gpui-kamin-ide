//! Only the host commits a choice. Open, close and selection travel in the
//! order in which the window saw them, without blocking its UI thread.
use crate::host_link::{self, ShellEvent};
use kamin_ws::RequestError;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, mpsc};

type Work = Box<dyn FnOnce() + Send>;

fn sender() -> mpsc::Sender<Work> {
    let (send, recv) = mpsc::channel::<Work>();
    std::thread::spawn(move || {
        for run in recv {
            run();
        }
    });
    send
}

pub(crate) fn dispatch(method: &str, work: impl FnOnce() + Send + 'static) {
    static STRIP: LazyLock<mpsc::Sender<Work>> = LazyLock::new(sender);
    if method.starts_with("kamin:sessions:") {
        STRIP.send(Box::new(work)).expect("session sender stopped");
    } else {
        std::thread::spawn(work);
    }
}

/// A successful reply needs no second copy of the ordered change event.
pub(super) fn acknowledge(method: &str, args: &mut Vec<Value>) {
    let arity = match method {
        "kamin:sessions:delete" => 1,
        "kamin:sessions:setPinned"
        | "kamin:sessions:rename"
        | "kamin:sessions:setColor"
        | "kamin:sessions:reorder" => 2,
        _ => return,
    };
    if args.len() == arity {
        args.push(Value::from("ack"));
    }
}

/// The order is assigned by the worker, never by a second thread at retry.
pub(super) fn request(
    method: &str,
    mut args: Vec<Value>,
    numbered: bool,
) -> Result<Value, RequestError> {
    static ORDER: AtomicU64 = AtomicU64::new(1);
    static STRIP: LazyLock<String> = LazyLock::new(|| {
        let start = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        format!("{}-{}", std::process::id(), start.as_nanos())
    });
    if !numbered {
        return super::rpc::ask(method, args);
    }
    args.push(json!({"strip":*STRIP,"order":ORDER.fetch_add(1,Ordering::Relaxed)}));
    retry(
        || super::rpc::ask(method, args.clone()),
        || {
            // A transport can fail before WsConnected reaches the window. Only
            // this worker waits. Never resend a negative application reply.
            for _ in 0..100 {
                std::thread::sleep(std::time::Duration::from_millis(100));
                if host_link::client().is_some() {
                    return true;
                }
            }
            false
        },
    )
}

fn retry(
    mut ask: impl FnMut() -> Result<Value, RequestError>,
    connected: impl FnOnce() -> bool,
) -> Result<Value, RequestError> {
    let answer = ask();
    if matches!(answer, Err(RequestError::Unanswered(_))) && connected() {
        ask()
    } else {
        answer
    }
}

pub(crate) fn select(generation: u64, id: String, action: Option<&'static str>, numbered: bool) {
    const METHOD: &str = "kamin:sessions:setActive";
    dispatch(METHOD, move || {
        let args = vec![
            json!(id),
            json!("active-only"),
            json!(action),
            json!(generation),
        ];
        let answer = request(METHOD, args, numbered).map_err(RequestError::message);
        if let Some(tx) = host_link::event_tx() {
            let _ = tx.try_send(ShellEvent::SessionSelectSettled(generation, answer));
        }
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_an_unanswered_request_may_be_repeated() {
        use super::*;
        let mut first = true;
        let answer = retry(
            || {
                if std::mem::take(&mut first) {
                    Err(RequestError::Unanswered("link".into()))
                } else {
                    Ok(json!("same decision"))
                }
            },
            || true,
        );
        assert_eq!(answer, Ok(json!("same decision")));
        assert!(
            retry(
                || Err(RequestError::Rejected("no".into())),
                || panic!("no retry")
            )
            .is_err()
        );
    }

    #[test]
    fn a_close_and_explicit_reopen_cannot_overtake_a_selection() {
        let sender = super::sender();
        let (send, recv) = std::sync::mpsc::channel();
        for name in ["select", "close", "open"] {
            let tx = send.clone();
            sender
                .send(Box::new(move || tx.send(name).unwrap()))
                .unwrap();
        }
        drop(send);
        assert_eq!(
            recv.into_iter().collect::<Vec<_>>(),
            ["select", "close", "open"]
        );
    }
}
