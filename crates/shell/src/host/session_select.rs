//! One sender for `kamin:sessions:setActive`. Clicks used to send from a new
//! OS thread each, so a request for an earlier click could reach the host
//! last and leave it there. Here requests go out one at a time, and a click
//! made while one is in flight replaces any click still waiting: the host
//! always ends on the latest choice.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::json;

use crate::host_link::ShellEvent;
use crate::web::held;

#[derive(Debug, Default)]
struct Queue {
    /// The latest click not sent yet.
    waiting: Option<Select>,
    /// A sender thread is running.
    sending: bool,
}

impl Queue {
    /// Record a click; true when a sender has to be started for it.
    fn offer(&mut self, select: Select) -> bool {
        self.waiting = Some(select);
        !std::mem::replace(&mut self.sending, true)
    }

    /// The next click to send; None ends the sender.
    fn next(&mut self) -> Option<Select> {
        let next = self.waiting.take();
        self.sending = next.is_some();
        next
    }
}

/// (generation, session, announce it again although it is already active).
type Select = (u64, String, bool);

static QUEUE: Mutex<Queue> = Mutex::new(Queue {
    waiting: None,
    sending: false,
});

/// Ask the host to make `id` active for selection `generation`; `again`
/// announces it to its owner even when it is active already. The host's
/// answer (its active session after the request), a refusal, or no host to
/// ask comes back as `ShellEvent::SessionSelectSettled`.
pub(crate) fn select(generation: u64, id: String, again: bool) {
    let start = QUEUE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .offer((generation, id, again));
    if start {
        std::thread::spawn(send_all);
    }
}

fn send_all() {
    loop {
        let next = QUEUE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .next();
        let Some((generation, id, again)) = next else {
            return;
        };
        let answer = match crate::host_link::client() {
            Some(client) => client
                .request(
                    "kamin:sessions:setActive",
                    vec![
                        json!(id),
                        json!("active-only"),
                        json!(again.then_some("again")),
                        json!(generation),
                    ],
                )
                .map(|snapshot| active_of(&snapshot)),
            None => Err("kamin-host is not connected".to_string()),
        };
        if let Some(tx) = crate::host_link::event_tx() {
            let _ = tx.try_send(ShellEvent::SessionSelectSettled(generation, answer));
        }
    }
}

/// The page may load its chat for long. After this it is not going to answer,
/// and what is typed goes to it as it is.
const PATIENCE: Duration = Duration::from_secs(180);

/// Ask the Bridge until its page shows the chosen chat, then let in what was
/// typed for it. It has to come after the answer to `setActive`: then every
/// earlier choice has passed the Bridge and none can take the page away again.
pub(crate) fn ask_page() {
    let Some((choice, chat)) = held::to_ask() else {
        return;
    };
    std::thread::spawn(move || {
        let (began, mut pause) = (Instant::now(), Duration::from_millis(100));
        while held::awaits(choice) {
            let args = vec![json!("claude-bridge.showsSession"), json!(chat)];
            let proof = super::shown::Confirmation::query(&chat);
            let shows = crate::host_link::client()
                .is_some_and(|it| it.request("kamin:command:execute", args) == Ok(json!(true)));
            if shows {
                let Some(keys) = held::release(choice) else {
                    return;
                };
                let ms = began.elapsed().as_millis();
                crate::web::startup_log(format!("[keys] {keys} let into a chat after {ms} ms"));
                if let Some(proof) = proof
                    && let Some(tx) = crate::host_link::event_tx()
                {
                    let _ = tx.try_send(ShellEvent::ChatBound(proof));
                }
                return;
            }
            if began.elapsed() > PATIENCE && held::awaits(choice) {
                held::leave();
                return;
            }
            std::thread::sleep(pause);
            pause = (pause * 2).min(Duration::from_secs(1));
        }
    });
}

/// The active session named by the host's answer to `setActive`.
fn active_of(snapshot: &serde_json::Value) -> Option<String> {
    snapshot
        .get("activeSessionId")
        .and_then(|id| id.as_str())
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::Queue;

    #[test]
    fn the_answer_names_the_hosts_active_session() {
        let answer = serde_json::json!({ "activeSessionId": "a", "sessions": [] });
        assert_eq!(super::active_of(&answer), Some("a".to_string()));
        let compact = serde_json::json!({ "activeSessionId": "b" });
        assert_eq!(super::active_of(&compact), Some("b".to_string()));
        let none = serde_json::json!({ "activeSessionId": null });
        assert_eq!(super::active_of(&none), None);
    }

    #[test]
    fn clicks_made_while_one_is_sent_collapse_into_the_latest() {
        let mut queue = Queue::default();
        assert!(
            queue.offer((1, "b".into(), false)),
            "the first click starts the sender"
        );
        assert_eq!(queue.next(), Some((1, "b".into(), false)));
        assert!(!queue.offer((2, "c".into(), false)), "one sender at a time");
        assert!(!queue.offer((3, "d".into(), true)));
        assert_eq!(queue.next(), Some((3, "d".into(), true)));
        assert_eq!(queue.next(), None);
        assert!(
            queue.offer((4, "e".into(), false)),
            "an idle queue starts a new sender"
        );
    }
}
