//! What the tests of the window ask about held keys.

use super::state;

use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

#[test]
fn quit_waits_for_both_the_recipient_and_the_draft_acknowledgement() {
    use super::{await_recipient, put_away, recipient, unsaved};
    let n = await_recipient();
    type_in("", "my last line");
    let deadline = Instant::now() + Duration::from_secs(2);
    let pause = async |_: Duration| std::future::pending::<()>().await;
    let poll = |until| {
        let mut task = std::pin::pin!(put_away(until, &pause));
        task.as_mut().poll(&mut Context::from_waker(Waker::noop()))
    };
    assert_eq!(poll(deadline), Poll::Pending);
    assert_eq!(poll(Instant::now()), Poll::Ready(vec![String::new()]));
    assert!(
        !unsaved().is_empty(),
        "reaching the deadline requires consent"
    );
    assert!(drafts().is_empty());
    recipient(n, Some("neighbour"));
    assert_eq!(drafts(), ["neighbour: my last line"]);
    assert_eq!(poll(deadline), Poll::Pending);
    let write = state().owed.to_store().unwrap();
    state().owed.stored(write.number, true, false);
    assert_eq!(poll(deadline), Poll::Ready(vec![]));
    assert!(unsaved().is_empty());
}

#[test]
fn no_recipient_keeps_the_whole_line_until_it_is_copied() {
    use super::{await_recipient, copy_uncopied, preview, recipient, unsaved};
    let n = await_recipient();
    let text = "a".repeat(90);
    type_in("", &text);
    assert!(!unsaved().is_empty());
    recipient(n, None);
    assert!(!unsaved().is_empty());
    assert!(preview().unwrap().ends_with("..."));
    assert!(copy_uncopied(|value| value == text));
    assert!(unsaved().is_empty());
}

/// Typed text without a keyboard.
pub(crate) fn type_in(view: &str, text: &str) {
    text.chars()
        .for_each(|ch| crate::web::typed::send_without_key(view, ch));
}

pub(crate) fn waiting() -> String {
    let mut state = state();
    let Some(held) = state.held.as_mut() else {
        return String::new();
    };
    let text = held.line.take();
    held.line.put(&text);
    text
}

pub(crate) fn drafts() -> Vec<String> {
    let state = state();
    let words = state.owed.words.iter();
    words
        .map(|words| format!("{}: {}", words.chat, words.text))
        .collect()
}
