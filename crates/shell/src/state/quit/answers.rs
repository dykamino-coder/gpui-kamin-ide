//! What the final save waits for: an answer, or its deadline.
use kamin_ws::PendingRequest;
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
