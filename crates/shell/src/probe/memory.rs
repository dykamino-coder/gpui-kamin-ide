//! `{"cmd":"memory"}`: what the program's own process holds, by owner.
//!
//! The pictures belong to the windows and can only be read on their thread, so the
//! probe's thread sends a request and waits for the answer. The heap is the
//! allocator's own account of itself.

use serde_json::{Map, Value, json};
use std::sync::{OnceLock, mpsc};
use std::time::Duration;

type Reply = mpsc::Sender<Value>;

static REQUESTS: OnceLock<smol::channel::Sender<Reply>> = OnceLock::new();

/// How long the probe waits for the window's thread.
const ANSWER_WITHIN: Duration = Duration::from_secs(5);

/// Answer the requests on the windows' thread for as long as the program runs.
pub(crate) fn serve(cx: &mut gpui::App) {
    let (tx, rx) = smol::channel::unbounded::<Reply>();
    if REQUESTS.set(tx).is_err() {
        return;
    }
    cx.spawn(async move |cx| {
        while let Ok(reply) = rx.recv().await {
            let windows = cx.update(windows);
            // The probe may have stopped waiting.
            _ = reply.send(windows);
        }
    })
    .detach();
}

/// One entry per window: bytes of pictures by owner and in all.
fn windows(cx: &mut gpui::App) -> Value {
    let mut all = Vec::new();
    for handle in cx.windows() {
        let mut owners = Map::new();
        let mut total = 0;
        let read = handle.update(cx, |_, window, _| {
            window.gpu_memory(&mut |owner, bytes, used| {
                total += bytes;
                add(&mut owners, owner, bytes, used);
            });
        });
        if read.is_ok() {
            all.push(json!({"total": total, "owners": owners}));
        }
    }
    Value::Array(all)
}

/// Sum the textures of one owner: how many, their bytes and the bytes in use.
fn add(owners: &mut Map<String, Value>, owner: &str, bytes: u64, used: u64) {
    let sum = owners
        .entry(owner)
        .or_insert_with(|| json!({"count": 0, "bytes": 0, "used": 0}));
    for (field, more) in [("count", 1), ("bytes", bytes), ("used", used)] {
        let old = sum[field].as_u64().unwrap_or(0);
        sum[field] = json!(old + more);
    }
}

pub(crate) fn snapshot() -> Value {
    let (tx, rx) = mpsc::channel();
    let asked = REQUESTS
        .get()
        .is_some_and(|requests| requests.try_send(tx).is_ok());
    if !asked {
        return json!({"ok": false, "err": "the window has not started"});
    }
    let Ok(windows) = rx.recv_timeout(ANSWER_WITHIN) else {
        return json!({"ok": false, "err": "the window did not answer"});
    };
    let heap = kamin_alloc::statistics();
    json!({
        "ok": true,
        "windows": windows,
        "heap": heap.and_then(|text| serde_json::from_str::<Value>(&text).ok()),
    })
}

#[cfg(test)]
mod tests {
    use super::add;
    use serde_json::{Map, Value};

    #[test]
    fn textures_of_one_owner_are_summed() {
        let mut owners = Map::new();
        add(&mut owners, "gpu/group/pool", 100, 40);
        add(&mut owners, "gpu/group/pool", 20, 20);
        add(&mut owners, "gpu/target/frame", 7, 7);
        assert_eq!(owners["gpu/group/pool"]["count"], 2);
        assert_eq!(owners["gpu/group/pool"]["bytes"], 120);
        assert_eq!(owners["gpu/group/pool"]["used"], 60);
        assert_eq!(owners["gpu/target/frame"]["count"], 1);
    }

    #[test]
    fn the_allocator_tells_what_it_has_committed() {
        let text = kamin_alloc::statistics().expect("the allocator answers");
        let heap: Value = serde_json::from_str(&text).expect("valid JSON");
        assert!(heap.to_string().contains("committed"));
    }
}
