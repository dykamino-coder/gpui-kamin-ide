//! Delivery ACKs of host→page frames: one page request carries many, and they
//! never wait behind the page's own frames. They are not journaled: a lost ACK
//! is settled by the host's own deadline for that post.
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
