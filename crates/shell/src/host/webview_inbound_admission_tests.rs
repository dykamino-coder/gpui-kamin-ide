//! Проверки допуска и адреса отказа через настоящий native приёмник.
use super::*;

#[test]
fn host_audit_completed_documents_do_not_exhaust_active_admission() {
    let _serial = view_resolution::serial_test();
    let docs: Vec<_> = (0..512)
        .map(|i| Document::new(&format!("dedup-{i}")))
        .collect();
    for doc in &docs {
        QUEUE.lock().unwrap().entries.insert(
            (doc.owner.clone(), doc.document),
            Entry {
                sequence: 1,
                result: "ok",
                bytes: 0,
                notice: false,
                job: None,
            },
        );
    }
    let next = Document::new("dedup-next");
    assert_eq!(submit(next.body(1, "new address")), "pending");
    let original = &docs[0];
    webview_state::begin_document(&original.owner);
    let revised = Document {
        id: original.id.clone(),
        owner: original.owner.clone(),
        document: webview_state::document(&original.owner).unwrap(),
    };
    assert_eq!(submit(revised.body(1, "new revision")), "pending");
    assert!(
        !QUEUE
            .lock()
            .unwrap()
            .entries
            .contains_key(&(original.owner.clone(), original.document))
    );
}

#[test]
fn host_audit_large_waiter_does_not_block_eligible_small_neighbor() {
    let _serial = view_resolution::serial_test();
    let a = Document::new("fair-large-a");
    let b = Document::new("fair-large-b");
    let head = Document::new("fair-head");
    let small = Document::new("fair-small");
    let large = "x".repeat(MAX_BODY - 1024);
    assert_eq!(submit(a.body(1, &large)), "pending");
    assert_eq!(submit(b.body(1, &large)), "pending");
    assert_eq!(submit(head.body(1, &"x".repeat(4096))), "busy");
    assert_eq!(submit(small.body(1, "eligible")), "pending");
}

#[test]
fn host_audit_notice_preserves_full_sender_document_through_native_rpc() {
    let _serial = view_resolution::serial_test();
    let receiver = crate::host::webview_protocol_tests::Receiver::new();
    let doc = Document::new("notice-long-document");
    let target = json!([
        "editor",
        "extension-with-a-long-owner".repeat(10),
        "document",
        1
    ])
    .to_string();
    let notice = json!({"__kaminTransportFailed":true,"__view":doc.id,
        "document":doc.document,"transportSequence":23,"targetDocument":target,"reason":"failed"})
    .to_string();
    assert_eq!(submit(notice.clone()), "ok");
    assert_eq!(submit(notice), "ok");
    tick();
    let received = receiver.next("kamin:webview:inbound");
    assert_eq!(received[1]["document"], target);
    assert_eq!(received[1]["sequence"], 23);
}

#[test]
fn host_audit_closed_owner_releases_jobs_and_waiting_admission() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("closed-owner-admission");
    let address = (doc.owner.clone(), doc.document);
    assert_eq!(submit(doc.body(1, "pending")), "pending");
    QUEUE
        .lock()
        .unwrap()
        .waiting
        .push_back((address.clone(), Instant::now(), 7));
    drop(doc);
    let queue = QUEUE.lock().unwrap();
    assert!(!queue.entries.contains_key(&address));
    assert!(!queue.waiting.iter().any(|(key, _, _)| key == &address));
}
