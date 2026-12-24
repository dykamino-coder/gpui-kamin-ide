//! Completion advances a backlog without a new page frame or polling timer.
use super::*;

#[test]
fn a_completed_batch_sends_the_remainder_in_the_same_worker_pass() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-completion-backlog");
    let frames: Vec<Value> = (1..=257)
        .map(|n| serde_json::from_str(&doc.body(n, &n.to_string())).unwrap())
        .collect();
    let body = json!({"__view":doc.id,"document":doc.document,"__kaminFrames":frames});
    assert_eq!(submit(body.to_string()), "ok");
    let receiver = Receiver::new();
    tick();
    let first = receiver.next("kamin:webview:inboundBatch");
    assert_eq!(first[1].as_array().unwrap().len(), 256);
    assert_eq!(first[1][0], "1");
    assert_eq!(first[1][255], "256");

    // The real RPC barrier guarantees that the batch's completion arrived.
    // This one pass must consume it AND send the remaining frame. No page
    // submit, retry timer or second tick may be needed to advance the queue.
    settle(&receiver);
    assert_eq!(
        receiver.next("kamin:webview:inboundBatch")[1],
        json!(["257"])
    );
    settle(&receiver);
    assert!(
        QUEUE.lock().unwrap().entries[&(doc.owner.clone(), doc.document)]
            .jobs
            .is_empty()
    );
}

/// A refused notice waits at the head of its document until the document is
/// replaced; the frames behind it go then, without a new frame of the page.
#[test]
fn a_replaced_document_wakes_the_queue() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-replaced-document");
    while WAKE.1.try_recv().is_ok() {}
    crate::host::webview_state::bind(&doc.id, "another-provider");
    assert!(WAKE.1.try_recv().is_ok());
    crate::host::webview_state::bind(&doc.id, "another-provider");
    assert!(WAKE.1.try_recv().is_err(), "nothing changed");
}
