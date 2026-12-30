//! The disk is slow or refuses: pages and the host go on.
use super::*;
use crate::host::webview_journal::tests as journal;
use std::time::Duration;

const QUICK: Duration = Duration::from_millis(500);

/// Every operation of the disk takes two seconds. The page's frame reaches the
/// host, the next one too, and another document is not held by the first.
#[test]
fn a_slow_disk_holds_neither_the_page_nor_the_host_nor_another_document() {
    let _serial = view_resolution::serial_test();
    journal::settle();
    let slow = crate::disk::slow(&journal::folder(), Duration::from_secs(2));
    let (a, b) = (Document::new("disk-slow-a"), Document::new("disk-slow-b"));
    let receiver = Receiver::new();
    let started = Instant::now();
    for (doc, sequence, text) in [(&a, 1, "one"), (&a, 2, "two"), (&b, 1, "other")] {
        assert_eq!(submit(doc.body(sequence, text)), "ok");
        tick();
        assert_eq!(
            receiver.next("kamin:webview:inboundBatch")[1],
            json!([text])
        );
        settle(&receiver);
        println!("{text}: answered after {:?}", started.elapsed());
    }
    assert!(
        started.elapsed() < QUICK,
        "the pages waited {:?}",
        started.elapsed()
    );
    drop(slow);
    journal::settle();
    let left = journal::lines(&journal::folder());
    assert!(
        !left.iter().any(|l| l.contains("disk-slow-")),
        "all is answered"
    );
}

/// The page is closed or reloaded while its frames wait for the host.
#[test]
fn frames_of_a_page_that_is_gone_reach_the_host_in_order_and_once() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-left");
    let address = (doc.owner.clone(), doc.document);
    {
        let receiver = Receiver::with_reply(u64::MAX - 4, true);
        assert_eq!(submit(doc.body(1, "never replies")), "ok");
        tick();
        receiver.next("kamin:webview:inboundBatch");
        assert_eq!(submit(doc.body(2, "typed later")), "ok");
        webview_state::begin_document(&doc.owner);
    }
    assert_eq!(submit(doc.body(3, "too late")), "cancelled");
    let next = Document {
        id: doc.id.clone(),
        owner: doc.owner.clone(),
        document: webview_state::document(&doc.owner).unwrap(),
    };
    let receiver = Receiver::with_reply(u64::MAX - 5, true);
    tick();
    // The host knows that these are not the words of the page shown now.
    assert_eq!(
        receiver.next("kamin:webview:inboundBatch")[1],
        json!([{"__kaminLeft":true,"msg":"never replies"},
            {"__kaminLeft":true,"msg":"typed later"}])
    );
    settle(&receiver);
    assert!(!QUEUE.lock().unwrap().entries.contains_key(&address));
    assert_eq!(submit(next.body(1, "the new page")), "ok");
    tick();
    assert_eq!(
        receiver.next("kamin:webview:inboundBatch")[1],
        json!(["the new page"])
    );
    settle(&receiver);
    receiver.client.request("fixture:barrier", vec![]).unwrap();
    assert_eq!(receiver.next_method(), "fixture:barrier", "nothing twice");
    journal::settle();
    let left = journal::lines(&journal::folder());
    assert!(!left.iter().any(|l| l.contains("typed later")));
}

/// Nothing can be written. A host that is there still gets the frame; one
/// that nobody takes is refused to its page, not kept in silence.
#[test]
fn a_failed_write_is_told_to_the_page_only_when_no_host_takes_the_frame() {
    let _serial = view_resolution::serial_test();
    journal::settle();
    let before = journal::folder();
    let blocked = crate::test_temp::dir("inbound-blocked-journal");
    journal::use_dir(&blocked);
    std::fs::remove_dir_all(&blocked).unwrap();
    std::fs::write(&blocked, "in the way").unwrap();
    let doc = Document::new("inbound-unsaved");
    let address = (doc.owner.clone(), doc.document);
    let waiting = || QUEUE.lock().unwrap().entries[&address].jobs.len();
    assert_eq!(submit(doc.body(1, "no host")), "ok");
    journal::settle();
    assert_eq!(waiting(), 1);
    tick();
    assert_eq!(waiting(), 0, "refused");
    let receiver = Receiver::new();
    assert_eq!(submit(doc.body(2, "a host")), "ok");
    journal::settle();
    tick();
    assert_eq!(
        receiver.next("kamin:webview:inboundBatch")[1],
        json!(["a host"])
    );
    tick();
    assert!(waiting() <= 1);
    settle(&receiver);
    assert_eq!(waiting(), 0);
    std::fs::remove_file(&blocked).unwrap();
    journal::use_dir(&before);
}

/// The page is ready; the frames of an earlier run come from the journal.
fn replay(owner: &str) {
    crate::host::webview_journal::replay(owner, replayed);
    journal::settle();
}

#[test]
fn a_restart_replays_what_the_host_never_answered_once_the_page_is_ready() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-replay");
    // An earlier run journaled two frames of this owner and died.
    journal::write_earlier_run(
        &doc.owner,
        &doc.id,
        &[json!({"kind":"send","n":1}), json!({"kind":"send","n":2})],
    );
    let receiver = Receiver::new();
    replay(&doc.owner);
    tick();
    let first = receiver.next("kamin:webview:inboundBatch");
    assert_eq!(
        first[1],
        json!([{"kind":"send","n":1,"__kaminReplayed":true},
            {"kind":"send","n":2,"__kaminReplayed":true}])
    );
    assert_eq!(first[2], json!(doc.owner));
    settle(&receiver);
    replay(&doc.owner);
    tick();
    receiver.client.request("fixture:barrier", vec![]).unwrap();
    assert_eq!(
        receiver.next_method(),
        "fixture:barrier",
        "replayed only once"
    );
}
