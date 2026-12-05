//! Один ограниченный работник обратного IPC. Порядок принимается до RPC, не зависит от потоков POST.
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{
    LazyLock, Mutex, OnceLock,
    atomic::{AtomicUsize, Ordering},
    mpsc::{SyncSender, sync_channel},
};

// Включает base64-вложения и JSON-конверт; совпадает с webview_transport.js.
pub(crate) const MAX_BODY: usize = 32 * 1024 * 1024;
const MAX_PENDING: usize = 64 * 1024 * 1024;
struct Message {
    id: String,
    owner: String,
    document: u64,
    value: Value,
    bytes: usize,
}
static SEQUENCES: LazyLock<Mutex<HashMap<(String, u64), u64>>> = LazyLock::new(Default::default);
static BYTES: AtomicUsize = AtomicUsize::new(0);
static SENDER: OnceLock<SyncSender<Message>> = OnceLock::new();

pub(crate) fn forget(owner: &str) {
    SEQUENCES.lock().unwrap().retain(|(key, _), _| key != owner);
}

fn sender() -> &'static SyncSender<Message> {
    SENDER.get_or_init(|| {
        let (tx, rx) = sync_channel::<Message>(512);
        std::thread::spawn(move || {
            while let Ok(message) = rx.recv() {
                deliver(&message);
                BYTES.fetch_sub(message.bytes, Ordering::Relaxed);
            }
        });
        tx
    })
}

pub(crate) fn accept(body: String) -> bool {
    if body.len() > MAX_BODY {
        return false;
    }
    let Ok(value) = serde_json::from_str::<Value>(&body) else {
        return false;
    };
    if value["__kaminState"] == true {
        return super::webview_state::receive(&value);
    }
    if value["__kaminReady"] == true {
        let Some(id) = value["__view"].as_str() else {
            return false;
        };
        let (Some(document), Some(incarnation)) =
            (value["document"].as_u64(), value["incarnation"].as_u64())
        else {
            return false;
        };
        return crate::web::document_ready(id, incarnation, document);
    }
    if value["__kaminWebview"] != true {
        return false;
    }
    let Some(id) = value["__view"].as_str() else {
        return false;
    };
    let owner = super::webview_owner::key(id);
    let Some(document) = value["document"].as_u64() else {
        return false;
    };
    let Some(sequence) = value["transportSequence"].as_u64() else {
        return false;
    };
    if !super::webview_owner::active(&owner)
        || !super::webview_state::accepts_document(&owner, document)
    {
        return false;
    }
    let mut sequences = SEQUENCES.lock().unwrap();
    let address = (owner.clone(), document);
    let previous = sequences.get(&address).copied().unwrap_or(0);
    // Ответ POST мог потеряться после принятия: повтор подтверждаем без второй доставки.
    if sequence > 0 && sequence <= previous {
        return true;
    }
    if sequence != previous + 1 {
        crate::web::startup_log(format!(
            "[wv:reverse-rejected] view={id:?} expected={} actual={sequence}",
            previous + 1
        ));
        return false;
    }
    let bytes = body.len();
    if BYTES
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
            (n + bytes <= MAX_PENDING).then_some(n + bytes)
        })
        .is_err()
    {
        return false;
    }
    let message = Message {
        id: id.into(),
        owner: owner.clone(),
        document,
        value,
        bytes,
    };
    if sender().try_send(message).is_err() {
        BYTES.fetch_sub(bytes, Ordering::Relaxed);
        return false;
    }
    sequences.retain(|(key, revision), _| key != &owner || *revision == document);
    sequences.insert(address, sequence);
    true
}

fn deliver(message: &Message) {
    if !super::webview_owner::active(&message.owner)
        || !super::webview_state::accepts_document(&message.owner, message.document)
    {
        crate::web::startup_log(format!(
            "[wv:reverse-cancelled] view={:?} document={}",
            message.id, message.document
        ));
        return;
    }
    let msg = message.value.get("msg").cloned().unwrap_or(Value::Null);
    crate::ui::chat_webview::inbound_activity(&message.owner, &message.id, &msg);
    if let Some(client) = crate::host_link::client() {
        client.send(
            "kamin:webview:inbound",
            vec![json!(message.id), msg, json!(message.owner)],
        );
    }
}
