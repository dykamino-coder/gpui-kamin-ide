//! Deterministic admission/deadline tests, including a real unanswered WS RPC.
use super::*;
use crate::host::{view_resolution, webview_editor, webview_page, webview_state};

struct Document {
    id: String,
    owner: String,
    document: u64,
}
impl Document {
    fn new(id: &str) -> Self {
        let owner = json!(["editor", "audit.inbound", "test", id, false]).to_string();
        assert!(webview_page::register_editor(id, &owner));
        webview_state::begin_document(&owner);
        Self {
            id: id.into(),
            document: webview_state::document(&owner).unwrap(),
            owner,
        }
    }
    fn body(&self, sequence: u64, msg: &str) -> String {
        json!({"__kaminWebview":true,"__view":self.id,"document":self.document,
            "transportSequence":sequence,"msg":msg})
        .to_string()
    }
    fn expire(&self) {
        QUEUE
            .lock()
            .unwrap()
            .entries
            .get_mut(&(self.owner.clone(), self.document))
            .unwrap()
            .job
            .as_mut()
            .unwrap()
            .started = Instant::now() - Duration::from_secs(25);
    }
}
impl Drop for Document {
    fn drop(&mut self) {
        webview_editor::close(&self.id);
    }
}

#[test]
fn host_audit_unanswered_reverse_rpc_expires_without_blocking_neighbor_or_redispatch() {
    let _serial = view_resolution::serial_test();
    let receiver = crate::host::webview_protocol_tests::Receiver::new();
    let a = Document::new("inbound-unanswered-a");
    let b = Document::new("inbound-unanswered-b");
    let body = a.body(1, "never replies");
    assert_eq!(submit(body.clone()), "pending");
    tick();
    assert_eq!(receiver.next("kamin:webview:inbound")[0], a.id);
    assert_eq!(submit(b.body(1, "neighbor")), "pending");
    tick();
    assert_eq!(receiver.next("kamin:webview:inbound")[0], b.id);
    receiver.client.request("fixture:barrier", vec![]).unwrap();
    receiver.next("fixture:barrier");
    tick();
    assert_eq!(submit(b.body(1, "neighbor")), "ok");
    assert_eq!(submit(body.clone()), "pending");
    a.expire();
    tick();
    // Expired: final and never redispatched (the same sequence answers
    // "expired"), but the document is not dead: its successor is admitted.
    assert_eq!(submit(body), "expired");
    {
        let queue = QUEUE.lock().unwrap();
        let expired = &queue.entries[&(a.owner.clone(), a.document)];
        assert_eq!(expired.bytes, 0);
        assert!(expired.job.is_none());
    }
    assert_eq!(submit(a.body(3, "must stay in order")), "rejected");
    assert_eq!(submit(a.body(2, "after one missed deadline")), "pending");
    tick();
    assert_eq!(
        receiver.next("kamin:webview:inbound")[1],
        json!("after one missed deadline")
    );
}

#[test]
fn host_audit_reverse_admission_reserves_capacity_and_waits_fairly_for_release() {
    let _serial = view_resolution::serial_test();
    let a = Document::new("inbound-capacity-a");
    let b = Document::new("inbound-capacity-b");
    let c = Document::new("inbound-capacity-c");
    let large = "x".repeat(MAX_BODY - 1024);
    assert_eq!(submit(a.body(1, &large)), "pending");
    // A cannot consume the whole global budget; another owner has a full body slot.
    assert_eq!(submit(b.body(1, &large)), "pending");
    assert_eq!(submit(c.body(1, &"x".repeat(4096))), "busy");
    // Keep A and B occupying all capacity while C polls: it must not be recorded as failed.
    for _ in 0..260 {
        assert_eq!(submit(c.body(1, &"x".repeat(4096))), "busy");
    }
    // No host link: A was never dispatched, so it cannot expire. It stays
    // queued (and keeps its capacity) until a host is there to take it.
    a.expire();
    tick();
    assert_eq!(submit(a.body(1, &large)), "pending");
    assert_eq!(submit(c.body(1, &"x".repeat(4096))), "busy");
}

#[test]
fn host_audit_reconnect_retries_notice_but_never_uncertain_action() {
    let _serial = view_resolution::serial_test();
    let a = Document::new("inbound-reconnect-action");
    let b = Document::new("inbound-reconnect-notice");
    {
        let receiver = crate::host::webview_protocol_tests::Receiver::with_reply(u64::MAX, false);
        assert_eq!(submit(a.body(1, "never replies")), "pending");
        let notice = json!({"__kaminTransportFailed":true,"__view":b.id,
            "document":b.document,"transportSequence":1,"reason":"failed"})
        .to_string();
        assert_eq!(submit(notice), "ok");
        tick();
        receiver.next("kamin:webview:inbound");
        receiver.next("kamin:webview:inbound");
        receiver.client.request("fixture:barrier", vec![]).unwrap();
        receiver.next("fixture:barrier");
        tick();
        for _ in 0..20 {
            tick();
        }
        let queue = QUEUE.lock().unwrap();
        let notice = queue.entries[&(b.owner.clone(), b.document)]
            .job
            .as_ref()
            .unwrap();
        assert!(
            notice.request.is_none(),
            "a rejected notice hot-looped on the same link"
        );
    }
    // The host died holding A's request; even past the expiry age A is not
    // final: it waits for the next host.
    a.expire();
    tick();
    assert_eq!(submit(a.body(1, "never replies")), "pending");
    let receiver = crate::host::webview_protocol_tests::Receiver::with_reply(u64::MAX - 1, true);
    tick();
    let mut delivered = vec![
        receiver.next("kamin:webview:inbound")[0].clone(),
        receiver.next("kamin:webview:inbound")[0].clone(),
    ];
    delivered.sort_by_key(|v| v.to_string());
    let mut expected = vec![json!(a.id), json!(b.id)];
    expected.sort_by_key(|v| v.to_string());
    assert_eq!(
        delivered, expected,
        "the respawned host receives A once, and the notice"
    );
    receiver.client.request("fixture:barrier", vec![]).unwrap();
    receiver.next("fixture:barrier");
    tick();
    // Dispatched to a LIVE host and unanswered: only now can it become final.
    assert_eq!(submit(a.body(1, "never replies")), "pending");
    a.expire();
    tick();
    assert_eq!(submit(a.body(1, "never replies")), "expired");
    let queue = QUEUE.lock().unwrap();
    let notice = &queue.entries[&(b.owner.clone(), b.document)];
    assert_eq!(notice.result, "ok");
    assert!(notice.job.is_none());
}

#[path = "webview_inbound_admission_tests.rs"]
mod admission_tests;
