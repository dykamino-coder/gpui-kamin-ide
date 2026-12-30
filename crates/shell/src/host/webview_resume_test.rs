//! The parent stays up when only its extension child dies.
use super::*;

#[test]
fn resumes_an_unanswered_queue_on_the_same_link_without_resetting_page_numbers() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-resume");
    let receiver = Receiver::new();
    let address = (doc.owner.clone(), doc.document);
    assert_eq!(submit(doc.body(1, "during outage")), "ok");
    // The previous request was unanswered. Its link is still the current one.
    let link = crate::host_link::current_link().unwrap().0;
    QUEUE
        .lock()
        .unwrap()
        .entries
        .get_mut(&address)
        .unwrap()
        .sent_on = Some(link);
    tick();
    webview_page::publish(&doc.owner, "replacement", Vec::new());
    lifecycle::resumed(&doc.owner);
    assert_eq!(submit(doc.body(1, "duplicate")), "ok");
    assert_eq!(submit(doc.body(2, "resume")), "ok");
    tick();
    assert_eq!(
        receiver.next("kamin:webview:inboundBatch")[1],
        json!(["during outage"])
    );
    settle(&receiver);
    assert_eq!(
        receiver.next("kamin:webview:inbound")[1]["document"],
        "replacement"
    );
    settle(&receiver);
    assert_eq!(
        receiver.next("kamin:webview:inboundBatch")[1],
        json!(["resume"])
    );
    settle(&receiver);
    assert!(QUEUE.lock().unwrap().entries[&address].jobs.is_empty());
}
