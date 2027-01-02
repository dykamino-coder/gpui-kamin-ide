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

/// What a page says about its place on the screen: how high its part for writing
/// is, that it had nothing to scroll under the pointer, that its chat is there.
/// Not worth the ordered queue either: a lost turn of the wheel is turned again,
/// a chat not named is waited for only so long.
pub(super) fn place(value: &Value) -> Option<&'static str> {
    let view = value["__view"].as_str()?;
    if let Some(shown) = value.get("__kaminShown") {
        if let Some(proof) = super::shown::Confirmation::from_page(view, value, shown)
            && let Some(tx) = crate::host_link::event_tx()
        {
            let _ = tx.try_send(crate::events::ShellEvent::ChatBound(proof));
        }
        return Some("ok");
    }
    if let Some(handled) = value["__kaminEscape"].as_bool() {
        let owner = value["owner"].as_str()?;
        if super::webview_page::editor_owner(view).as_deref() == Some(owner)
            && super::webview_page::accepts(owner, value["document"].as_str()?)
            && let Some(tx) = crate::host_link::event_tx()
        {
            let _ = tx.try_send(crate::events::ShellEvent::PageEscape(owner.into(), handled));
        }
        return Some("ok");
    }
    if let Some(high) = value["__kaminFoot"].as_f64() {
        crate::web::page_head::foot::set(view, high);
        return Some("ok");
    }
    if let Some(number) = value["__kaminTakes"].as_u64() {
        let document = value["document"].as_u64()?;
        crate::web::held::answered(view, document, number, value["line"] == true);
        return Some("ok");
    }
    if let Some(mark) = value["__kaminCurrent"].as_u64() {
        if super::webview_state::accepts_document(view, value["document"].as_u64()?)
            && crate::web::outdated::current(view, mark)
            && let Some(tx) = crate::host_link::event_tx()
        {
            let current = ZenEvent::Current(view.to_owned());
            let _ = tx.try_send(crate::host_link::ShellEvent::Zen(current));
        }
        return Some("ok");
    }
    if value["__kaminLine"] == true {
        crate::web::held::nudge(view);
        return Some("ok");
    }
    if let Some(part) = value["__kaminTook"].as_u64() {
        let document = value["document"].as_u64()?;
        crate::web::held::took(view, document, part, value["has"] == true);
        return Some("ok");
    }
    let event = if let Some(down) = value["__kaminWheel"].as_f64() {
        ZenEvent::Wheel(down.clamp(-2000.0, 2000.0) as f32)
    } else if value["__kaminShowConsoles"] == true && view.starts_with("claudeBridgeChat.") {
        ZenEvent::Console(true)
    } else if value["__kaminStands"] == true {
        if !super::webview_state::accepts_document(view, value["document"].as_u64()?) {
            return Some("cancelled");
        }
        crate::web::held::nudge(view);
        ZenEvent::Stands(view.to_owned(), value["document"].as_u64()?)
    } else {
        return None;
    };
    if let Some(tx) = crate::host_link::event_tx() {
        let _ = tx.try_send(crate::host_link::ShellEvent::Zen(event));
    }
    Some("ok")
}
