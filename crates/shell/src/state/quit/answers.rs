//! What the final save waits for: an answer, or its deadline.
use kamin_ws::{PendingRequest, WsClient};
use serde_json::Value;
use std::time::{Duration, Instant};

pub(super) async fn reply(
    request: PendingRequest,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> Option<Value> {
    loop {
        if let Some(result) = request.poll() {
            return result.ok();
        }
        if Instant::now() >= deadline {
            return None;
        }
        pause(Duration::from_millis(5)).await;
    }
}

/// The answer of the editor journal, or `false` at the deadline.
pub(in crate::state) async fn written(
    journal: smol::channel::Receiver<bool>,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> bool {
    loop {
        match journal.try_recv() {
            Ok(saved) => return saved,
            Err(smol::channel::TryRecvError::Closed) => return false,
            Err(_) if Instant::now() >= deadline => return false,
            Err(_) => pause(Duration::from_millis(5)).await,
        }
    }
}

/// A step of the save slower than this is named in the journal.
const SLOW: Duration = Duration::from_millis(250);

pub(super) async fn asked(
    client: &WsClient,
    method: &str,
    params: Vec<Value>,
    deadline: Instant,
    pause: &impl AsyncFn(Duration),
) -> Option<Value> {
    let began = Instant::now();
    let answer = reply(client.request_pending(method, params), deadline, pause).await;
    let took = began.elapsed();
    if answer.is_none() || took >= SLOW {
        let end = if answer.is_some() {
            "answered"
        } else {
            "no answer"
        };
        let ms = took.as_millis();
        crate::web::startup_log(format!("[quit] {method}: {end} in {ms} ms"));
    }
    answer
}
