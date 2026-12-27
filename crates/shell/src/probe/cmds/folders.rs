//! The listener can accept a forwarded launch before the host connects.
//! Never acknowledge a folder just to drop it in an unconnected RPC worker.
use std::sync::Mutex;

static WAITING: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn deliver(
    queue: &mut Vec<String>,
    folder: Option<String>,
    mut send: impl FnMut(String),
    ready: bool,
) {
    queue.extend(folder);
    if ready {
        for item in queue.drain(..) {
            send(item)
        }
    }
}

fn update(folder: Option<String>) {
    let mut queue = WAITING.lock().unwrap();
    let client = crate::host_link::client();
    deliver(
        &mut queue,
        folder,
        |path| {
            if let Some(client) = &client {
                client.send(
                    "kamin:sessions:newSessionInFolder",
                    vec![serde_json::json!(path)],
                );
            }
        },
        client.is_some(),
    );
}

pub(crate) fn enqueue(path: String) {
    update(Some(path))
}
pub(crate) fn connected() {
    update(None)
}

#[cfg(test)]
mod tests {
    #[test]
    fn launch_guard_listener_before_host_preserves_folder_once() {
        let mut queue = Vec::new();
        let mut sent = Vec::new();
        super::deliver(&mut queue, Some("two".into()), |_| panic!(), false);
        for _ in 0..2 {
            super::deliver(&mut queue, None, |s| sent.push(s), true)
        }
        assert_eq!(sent, ["two"]);
    }
}
