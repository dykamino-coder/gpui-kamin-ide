//! Only the host commits a choice. Open, close and selection travel in the
//! order in which the window saw them, without blocking its UI thread.
use crate::host_link::{self, ShellEvent};
use serde_json::json;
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

pub(crate) fn select(generation: u64, id: String, action: Option<&'static str>) {
    const METHOD: &str = "kamin:sessions:setActive";
    dispatch(METHOD, move || {
        let args = vec![
            json!(id),
            json!("active-only"),
            json!(action),
            json!(generation),
        ];
        let answer = host_link::client()
            .ok_or_else(|| "kamin-host is not connected".to_string())
            .and_then(|client| client.request(METHOD, args));
        if let Some(tx) = host_link::event_tx() {
            let _ = tx.try_send(ShellEvent::SessionSelectSettled(generation, answer));
        }
    });
}

#[cfg(test)]
mod tests {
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
