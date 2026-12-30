//! Admission and the notice address, through the native receiver.
use super::*;

#[test]
fn reload_announces_native_epoch_before_the_first_business_frame() {
    let _serial = view_resolution::serial_test();
    let receiver = Receiver::new();
    let mut doc = Document::new("reload-after-refusal");
    webview_page::publish(&doc.owner, "same-html", vec![]);
    for _ in 0..2 {
        assert_eq!(submit(doc.body(1, "view:start")), "ok");
        tick();
        let loaded = receiver.next("kamin:webview:inbound");
        assert_eq!(
            loaded[1],
            json!({"__kaminLoaded":true,
            "document":"same-html", "epoch":doc.document})
        );
        settle(&receiver);
        assert_eq!(
            receiver.next("kamin:webview:inboundBatch")[1],
            json!(["view:start"])
        );
        settle(&receiver);
        let notice = json!({"__kaminTransportFailed":true,"__view":doc.id,
            "document":doc.document,"transportSequence":2,
            "targetDocument":"same-html","reason":"delivery refused"});
        assert_eq!(submit(notice.to_string()), "ok");
        tick();
        let failed = receiver.next("kamin:webview:inbound");
        assert_eq!(failed[1]["epoch"], doc.document);
        settle(&receiver);
        webview_state::begin_document(&doc.owner);
        doc.document = webview_state::document(&doc.owner).unwrap();
        assert_eq!(
            submit(notice.to_string()),
            "cancelled",
            "old-page failure cannot cross Reload"
        );
    }
}

#[test]
fn host_audit_answered_documents_do_not_exhaust_admission() {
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
                ..Default::default()
            },
        );
    }
    let next = Document::new("dedup-next");
    assert_eq!(submit(next.body(1, "new address")), "ok");
    let original = &docs[0];
    webview_state::begin_document(&original.owner);
    let revised = Document {
        id: original.id.clone(),
        owner: original.owner.clone(),
        document: webview_state::document(&original.owner).unwrap(),
    };
    assert_eq!(submit(revised.body(1, "new revision")), "ok");
    assert!(
        !QUEUE
            .lock()
            .unwrap()
            .entries
            .contains_key(&(original.owner.clone(), original.document)),
        "a finished retired revision holds nothing"
    );
}

// These budget tests stop with one undelivered frame per remaining owner,
// which the journal would keep for the next run.
fn finish_single_frame(doc: &Document) {
    crate::host::webview_journal::done(&(doc.owner.clone(), doc.document), 1);
}

#[test]
fn capacity_is_held_only_by_undelivered_frames() {
    let _serial = view_resolution::serial_test();
    let a = Document::new("inbound-capacity-a");
    let b = Document::new("inbound-capacity-b");
    let c = Document::new("inbound-capacity-c");
    // Two frames per owner fill the shared budget (each stays under one WS frame).
    let large = "x".repeat(MAX_BODY / 2 - 256 * 1024);
    for n in 1..=2 {
        assert_eq!(submit(a.body(n, &large)), "ok");
        assert_eq!(submit(b.body(n, &large)), "ok");
    }
    let small = "x".repeat(2 * 1024 * 1024);
    assert_eq!(submit(c.body(1, &small)), "busy");
    let receiver = Receiver::new();
    tick();
    for _ in 0..2 {
        settle(&receiver);
    }
    assert_eq!(submit(c.body(1, &small)), "ok");
    finish_single_frame(&c);
}

#[test]
fn host_audit_large_waiter_does_not_block_eligible_small_neighbor() {
    let _serial = view_resolution::serial_test();
    let a = Document::new("fair-large-a");
    let b = Document::new("fair-large-b");
    let head = Document::new("fair-head");
    let small = Document::new("fair-small");
    let large = "x".repeat(MAX_BODY - 1024);
    assert_eq!(submit(a.body(1, &large)), "ok");
    assert_eq!(submit(b.body(1, &large)), "ok");
    assert_eq!(submit(head.body(1, &"x".repeat(4096))), "busy");
    assert_eq!(submit(small.body(1, "eligible")), "ok");
    for doc in [&a, &b, &small] {
        finish_single_frame(doc);
    }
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
fn host_audit_closed_owner_releases_waiting_admission_and_keeps_its_frames() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("closed-owner-admission");
    let address = (doc.owner.clone(), doc.document);
    assert_eq!(submit(doc.body(1, "undelivered")), "ok");
    QUEUE
        .lock()
        .unwrap()
        .waiting
        .push_back((address.clone(), Instant::now(), 7));
    webview_editor::close(&doc.id);
    let queue = QUEUE.lock().unwrap();
    assert_eq!(queue.entries[&address].jobs.len(), 1);
    assert!(!queue.waiting.iter().any(|(key, _, _)| key == &address));
    drop(queue);
    finish_single_frame(&doc);
}
