//! Page→host frames: `ok` once durable, in-order delivery, redelivery on a new
//! link, replay after a restart. A real WS RPC receiver stands for the host.
use super::*;
use crate::host::webview_protocol_tests::Receiver;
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
}
impl Drop for Document {
    fn drop(&mut self) {
        webview_editor::close(&self.id);
    }
}

/// Let the host's answers to everything sent so far arrive, then advance.
fn settle(receiver: &Receiver) {
    receiver.client.request("fixture:barrier", vec![]).unwrap();
    receiver.next("fixture:barrier");
    tick();
}

#[test]
fn a_batch_is_journaled_whole_repeats_are_skipped_and_the_host_gets_each_frame_once_in_order() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-batch");
    let batch = |frames: &[(u64, &str)]| {
        let items: Vec<Value> = frames
            .iter()
            .map(|(n, msg)| serde_json::from_str(&doc.body(*n, msg)).unwrap())
            .collect();
        json!({"__view":doc.id,"document":doc.document,"__kaminFrames":items}).to_string()
    };
    assert_eq!(submit(doc.body(1, "a")), "ok");
    // A retry of a request the page never heard back from, plus what queued meanwhile.
    assert_eq!(submit(batch(&[(1, "a"), (2, "b"), (3, "c")])), "ok");
    assert_eq!(submit(batch(&[(5, "gap"), (6, "gap")])), "rejected");
    let other = json!({"__view":"another-view","document":doc.document,"__kaminFrames":[
        serde_json::from_str::<Value>(&doc.body(4, "d")).unwrap()]});
    assert_eq!(
        submit(other.to_string()),
        "rejected",
        "frames of one document only"
    );
    let receiver = Receiver::new();
    for expected in ["a", "b", "c"] {
        tick();
        assert_eq!(receiver.next("kamin:webview:inbound")[1], json!(expected));
        settle(&receiver);
    }
    receiver.client.request("fixture:barrier", vec![]).unwrap();
    assert_eq!(receiver.next_method(), "fixture:barrier", "nothing twice");
}

#[test]
fn ok_means_on_disk_and_the_next_frame_does_not_wait_for_the_host() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-durable");
    // No host at all: the page is still answered `ok` (one request per frame).
    let started = Instant::now();
    assert_eq!(submit(doc.body(1, "first")), "ok");
    assert_eq!(submit(doc.body(2, "second")), "ok");
    println!("two frames durable in {} us", started.elapsed().as_micros());
    assert_eq!(
        submit(doc.body(2, "second")),
        "ok",
        "a repeat is answered, not queued twice"
    );
    assert_eq!(submit(doc.body(4, "gap")), "rejected");
    let receiver = Receiver::new();
    tick();
    assert_eq!(receiver.next("kamin:webview:inbound")[1], json!("first"));
    settle(&receiver);
    assert_eq!(
        receiver.next("kamin:webview:inbound")[1],
        json!("second"),
        "in order"
    );
    settle(&receiver);
    assert!(
        QUEUE.lock().unwrap().entries[&(doc.owner.clone(), doc.document)]
            .jobs
            .is_empty()
    );
}

#[test]
fn an_unanswered_frame_goes_again_to_the_next_host_and_never_twice_to_one() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-reconnect");
    {
        let receiver = Receiver::with_reply(u64::MAX - 1, true);
        assert_eq!(submit(doc.body(1, "never replies")), "ok");
        tick();
        receiver.next("kamin:webview:inbound");
        for _ in 0..20 {
            tick();
        }
        receiver.client.request("fixture:barrier", vec![]).unwrap();
        assert_eq!(
            receiver.next_method(),
            "fixture:barrier",
            "nothing again on the same link"
        );
    }
    // The link went down with the request open (as when KaminIDE closes): that
    // is no answer, so the frame stays queued and journaled.
    for _ in 0..5 {
        tick();
    }
    assert_eq!(
        QUEUE.lock().unwrap().entries[&(doc.owner.clone(), doc.document)]
            .jobs
            .len(),
        1
    );
    let receiver = Receiver::with_reply(u64::MAX - 2, true);
    tick();
    assert_eq!(
        receiver.next("kamin:webview:inbound")[1],
        json!("never replies")
    );
}

#[test]
fn a_refused_frame_ends_the_document_visibly_and_leaves_the_journal() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-refused");
    let receiver = Receiver::with_reply(u64::MAX - 3, false);
    assert_eq!(submit(doc.body(1, "refused")), "ok");
    tick();
    receiver.next("kamin:webview:inbound");
    settle(&receiver);
    assert!(
        QUEUE.lock().unwrap().entries[&(doc.owner.clone(), doc.document)]
            .jobs
            .is_empty()
    );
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
}

#[test]
fn a_restart_replays_what_the_host_never_answered_once_the_page_is_ready() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-replay");
    // An earlier run journaled two frames of this owner and died.
    crate::host::webview_journal::write_earlier_run_for_tests(
        &doc.owner,
        &doc.id,
        &[json!({"kind":"send","n":1}), json!({"kind":"send","n":2})],
    );
    let receiver = Receiver::new();
    replay(&doc.owner);
    tick();
    let first = receiver.next("kamin:webview:inbound");
    assert_eq!(
        first[1],
        json!({"kind":"send","n":1,"__kaminReplayed":true})
    );
    assert_eq!(first[2], json!(doc.owner));
    settle(&receiver);
    assert_eq!(receiver.next("kamin:webview:inbound")[1]["n"], 2);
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

#[test]
fn a_replayed_frame_is_named_in_the_journal_without_its_arguments() {
    let line = replay_line(
        "view-1",
        &json!({"kind":"send","channel":"pty-submit-text","id":7,
            "args":["tab-1","private message text"]}),
    );
    assert_eq!(
        line,
        "[wv:replay] view=\"view-1\" kind=send channel=pty-submit-text id=7"
    );
    let hostile = replay_line("v", &json!({"channel":"a b\n[wv:fake] /x","id":null}));
    assert_eq!(
        hostile,
        "[wv:replay] view=\"v\" kind=- channel=abwv:fakex id=-"
    );
}

#[test]
fn the_host_hears_that_a_page_closes_before_it_closes() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-closing");
    webview_page::publish(&doc.owner, "generation:3", vec![]);
    let receiver = Receiver::new();
    webview_page::closing(&doc.id);
    let notice = receiver.next("kamin:webview:inbound");
    assert_eq!(notice[0], json!(doc.id));
    assert_eq!(
        notice[1],
        json!({"__kaminClosing":true,"document":"generation:3"})
    );
    assert_eq!(notice[2], json!(doc.owner));
}

#[test]
fn acks_travel_as_one_request_and_reach_the_host_each_with_its_owner() {
    let _serial = view_resolution::serial_test();
    let doc = Document::new("inbound-acks");
    let receiver = Receiver::new();
    let acks: Vec<_> = (1..=50)
        .map(|n| json!({"owner":"post-owner","document":"g:1","sequence":n,"accepted":true}))
        .collect();
    let body = json!({"__kaminAcks":acks,"__view":doc.id,"document":doc.document}).to_string();
    assert_eq!(submit(body), "ok");
    for n in 1..=50 {
        let ack = receiver.next("kamin:webview:inbound");
        assert_eq!(ack[1]["sequence"], n);
        assert_eq!(ack[2], json!("post-owner"));
    }
}

#[path = "webview_inbound_admission_tests.rs"]
mod admission_tests;
