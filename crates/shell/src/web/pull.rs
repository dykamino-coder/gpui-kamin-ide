//! Tells a page that messages wait for it in the outbox.
//!
//! A page is told as soon as a message arrives, on the thread that brought it,
//! and is not told again until it has come: one visit takes everything gathered
//! by then, so a page that is busy gets fewer, larger batches. The window's
//! repaint has no part in this: a reply of the host does not wait for a frame.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// A page that has not come for this long is told again: its document may have
/// been replaced before the script ran.
const LOST: Duration = Duration::from_secs(1);

/// When each page was told; absent once it has come.
static TOLD: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);

/// A message for `id` is in the outbox.
pub(super) fn request(id: &str) {
    let told = TOLD.lock().unwrap().contains_key(id);
    if !told {
        tell(id);
    }
}

fn tell(id: &str) {
    if !super::browsers::exists(id) {
        return;
    }
    let now = Instant::now();
    TOLD.lock().unwrap().insert(id.into(), now);
    super::respawn::PULL.at(now + LOST);
    super::diag_why::tick("pull/dispatched");
    super::diag_outbox::dispatched(id);
    super::browsers::execute_script(id, "window.__kaminPull()");
}

/// The page came for its messages. Called before the outbox is read: a message
/// that arrives from now on tells the page anew.
pub(super) fn came(id: &str) {
    TOLD.lock().unwrap().remove(id);
}

pub(super) fn watch_resume() {
    super::respawn::PULL.at(Instant::now() + LOST);
}

/// Once a second: pages that were told and did not come, while messages wait.
pub(super) fn retry() {
    let lost = {
        let told = TOLD.lock().unwrap();
        let now = Instant::now();
        for at in told.values() {
            if *at + LOST > now {
                super::respawn::PULL.at(*at + LOST);
            }
        }
        lost(&told, now)
    };
    for id in super::outbox::unconfirmed() {
        request(&id);
    }
    for id in lost {
        if super::outbox::waits(&id) {
            tell(&id);
        } else {
            came(&id);
        }
    }
}

fn lost(told: &HashMap<String, Instant>, now: Instant) -> Vec<String> {
    told.iter()
        .filter(|(_, at)| now.saturating_duration_since(**at) >= LOST)
        .map(|(id, _)| id.clone())
        .collect()
}

#[cfg(feature = "probe")]
pub(super) fn count() -> Option<usize> {
    TOLD.lock().ok().map(|told| told.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_told(id: &str) -> bool {
        TOLD.lock().unwrap().contains_key(id)
    }

    #[test]
    fn a_page_is_told_once_until_it_comes() {
        let _serial = crate::host::view_resolution::serial_test();
        let _cef = super::super::input::test_dispatch::capture();
        let id = "pull-told-once";
        let owner = serde_json::json!(["editor", "audit.pull", "test", id, false]).to_string();
        let (_, _browser) = super::super::browsers::ready_fixture(id, &owner, 1);
        super::super::take_repaint_request();
        request(id);
        let first = TOLD.lock().unwrap()[id];
        request(id);
        assert_eq!(
            TOLD.lock().unwrap()[id],
            first,
            "the first visit takes both"
        );
        assert!(!super::super::take_repaint_request(), "no window frame");
        came(id);
        assert!(!is_told(id));
        request(id);
        assert!(is_told(id), "a later message tells the page again");
        came(id);
    }

    #[test]
    fn a_page_that_is_not_open_is_not_remembered() {
        request("pull-not-open");
        assert!(!is_told("pull-not-open"));
    }

    #[test]
    fn only_a_page_silent_for_a_second_is_told_again() {
        let now = Instant::now() + LOST;
        let told = HashMap::from([
            ("silent".to_string(), now - LOST),
            ("just told".to_string(), now),
        ]);
        assert_eq!(lost(&told, now), ["silent"]);
    }
}
