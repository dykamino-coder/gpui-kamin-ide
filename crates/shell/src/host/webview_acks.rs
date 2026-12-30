//! Delivery ACKs of host→page frames: one page request carries many, and they
//! never wait behind the page's own frames. They are not journaled: a lost ACK
//! is settled by the host's own deadline for that post.
use crate::events::ZenEvent;
use serde_json::{Value, json};

const MAX_ACKS: usize = 4096;

pub(crate) fn forward(value: &Value) -> &'static str {
    let (Some(id), Some(acks)) = (value["__view"].as_str(), value["__kaminAcks"].as_array()) else {
        return "rejected";
    };
    if acks.len() > MAX_ACKS {
        return "rejected";
    }
    let Some(client) = crate::host_link::client() else {
        return "ok";
    };
    for ack in acks {
        let (Some(owner), Some(document), Some(sequence)) = (
            ack["owner"].as_str(),
            ack["document"].as_str(),
            ack["sequence"].as_u64(),
        ) else {
            continue;
        };
        let msg = json!({"__kaminAck":true,"owner":owner,"document":document,
            "sequence":sequence,"accepted":ack["accepted"] == true});
        client.send("kamin:webview:inbound", vec![json!(id), msg, json!(owner)]);
    }
    "ok"
}

/// What a page says about the canvas it stands on: it had nothing to scroll
/// under the pointer, or its chat is there. Not worth the ordered queue either:
/// a lost turn of the wheel is turned again, a chat not named is waited for
/// only so long.
pub(super) fn canvas(value: &Value) -> Option<ZenEvent> {
    if let Some(down) = value["__kaminWheel"].as_f64() {
        return Some(ZenEvent::Wheel(down.clamp(-2000.0, 2000.0) as f32));
    }
    let view = value["__view"].as_str()?;
    if value["__kaminShowConsoles"] == true && view.starts_with("claudeBridgeChat.") {
        return Some(ZenEvent::Console(true));
    }
    (value["__kaminStands"] == true).then(|| ZenEvent::Stands(view.to_owned()))
}

pub(super) fn tell(event: ZenEvent) -> &'static str {
    if let Some(tx) = crate::host_link::event_tx() {
        let _ = tx.try_send(crate::host_link::ShellEvent::Zen(event));
    }
    "ok"
}
