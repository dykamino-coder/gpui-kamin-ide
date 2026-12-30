//! Normal document teardown waits for its last local state, independently of the POST FIFO.
//! A failed handoff retains the renderer rather than silently losing the last input.
use std::collections::HashMap;
use std::sync::{
    LazyLock, Mutex,
    atomic::{AtomicU64, Ordering},
};
use std::time::{Duration, Instant};

type Continuation = Box<dyn FnOnce() -> bool + Send>;
struct Pending {
    token: u64,
    owner: String,
    incarnation: u64,
    document: u64,
    started: Instant,
    /// Its answer came and was not taken: another fault than a silent page.
    answered: bool,
    done: Continuation,
}
impl Pending {
    /// The shell still takes what this document sends. The last state of one it
    /// has turned away is of no use, and its page must not stay for want of it.
    fn counts(&self) -> bool {
        crate::host::webview_state::accepts_document(&self.owner, self.document)
    }
}
static PENDING: LazyLock<Mutex<HashMap<String, Pending>>> = LazyLock::new(Default::default);
static SERIAL: AtomicU64 = AtomicU64::new(1);

pub(super) fn pending(id: &str) -> bool {
    PENDING.lock().unwrap().contains_key(id)
}

pub(super) fn before(id: &str, done: impl FnOnce() + Send + 'static) {
    before_guarded(id, move || {
        done();
        true
    });
}

/// Keep owner data available until the renderer's final snapshot is accepted.
pub(crate) fn dispose_then(id: &str, done: impl FnOnce() + Send + 'static) {
    let id = id.to_string();
    before(&id.clone(), move || {
        super::browsers::dispose_now(&id);
        done();
    });
}

// A delayed destructive action revalidates its reason on the renderer thread.
pub(super) fn before_guarded(id: &str, done: impl FnOnce() -> bool + Send + 'static) {
    let Some((owner, incarnation, document)) = super::browsers::snapshot_address(id) else {
        done();
        return;
    };
    let token = SERIAL.fetch_add(1, Ordering::Relaxed);
    {
        let mut pending = PENDING.lock().unwrap();
        if let Some(previous) = pending.get_mut(id) {
            previous.done = Box::new(done);
            return;
        }
        super::respawn::HANDOFF.at(Instant::now() + Duration::from_secs(2));
        pending.insert(
            id.into(),
            Pending {
                token,
                owner,
                incarnation,
                document,
                started: Instant::now(),
                answered: false,
                done: Box::new(done),
            },
        );
    }
    request(id.to_owned(), incarnation, token);
}

// A throttled page must be able to post its final snapshot. Wake Chromium only:
// the panel stays hidden for the extension and never starts a catch-up.
fn request(id: String, incarnation: u64, token: u64) {
    super::input::run_on_cef(move || {
        if PENDING
            .lock()
            .unwrap()
            .get(&id)
            .is_none_or(|p| p.token != token)
        {
            return;
        }
        super::input::with_host(&id, incarnation, |host| {
            use cef::{ImplBrowser, ImplBrowserHost, ImplFrame};
            if !super::visibility::is_awake(&id) {
                host.was_hidden(0);
            }
            if let Some(frame) = host.browser().and_then(|b| b.main_frame()) {
                let js = format!("window.__kaminHandoff({token})");
                frame.execute_java_script(
                    Some(&js.as_str().into()),
                    Some(&"kamin://deliver".into()),
                    0,
                );
            }
        });
    });
}

pub(super) fn accept(id: &str, owner: &str, incarnation: u64, message: &serde_json::Value) -> bool {
    let Some(completed) = take_completed(id, owner, incarnation, message) else {
        return false;
    };
    let id = id.to_string();
    super::input::run_on_cef(move || {
        finish(&id, completed);
    });
    true
}

fn finish(id: &str, completed: Pending) {
    if super::browsers::token(id) == Some(completed.incarnation) && !(completed.done)() {
        cancel(id, completed.incarnation, completed.token);
    }
}

fn cancel(id: &str, incarnation: u64, token: u64) {
    super::browsers::execute_script(id, &format!("window.__kaminCancelHandoff({token})"));
    let id = id.to_owned();
    super::input::run_on_cef(move || {
        super::input::with_host(&id, incarnation, |host| {
            use cef::ImplBrowserHost;
            if !pending(&id)
                && !super::visibility::is_awake(&id)
                && !crate::host::webview_page::retained(&id)
            {
                host.was_hidden(1);
            }
        });
    });
}

fn take_completed(
    id: &str,
    owner: &str,
    incarnation: u64,
    message: &serde_json::Value,
) -> Option<Pending> {
    Some({
        let mut pending = PENDING.lock().unwrap();
        let p = pending.get_mut(id)?;
        p.answered = true;
        let document = message["document"].as_u64()?;
        if p.owner != owner
            || p.incarnation != incarnation
            || message["token"].as_u64() != Some(p.token)
        {
            return None;
        }
        // The token says which page was asked, and it answers for itself. Its state
        // counts only from the document that was served and is still the current one:
        // any other has been turned away, and nothing more will come from it.
        let counts = document == p.document && p.counts();
        if counts && !crate::host::webview_state::receive_owned(owner, message) {
            return None;
        }
        pending.remove(id).unwrap()
    })
}

/// The window no longer ticks the normal watchdog. During shutdown an
/// unanswered request must not retain the browser indefinitely. Only
/// address the exact renderer which sealed the document.
pub(super) fn retry_exit() -> usize {
    let waiting: Vec<_> = PENDING
        .lock()
        .unwrap()
        .iter()
        .map(|(id, p)| (id.clone(), p.incarnation, p.token))
        .collect();
    let count = waiting.len();
    for (id, incarnation, token) in waiting {
        request(id, incarnation, token);
    }
    count
}

/// A regular timeout keeps the page for retry. Only at process exit,
/// release unresponsive renderers after the final retry window instead.
pub(super) fn release_exit() -> usize {
    let waiting = std::mem::take(&mut *PENDING.lock().unwrap());
    let count = waiting.len();
    for (id, pending) in waiting {
        if super::browsers::token(&id) == Some(pending.incarnation) {
            super::browsers::close_now(&id);
        }
    }
    count
}

pub(super) fn watchdog() {
    let expired: Vec<_> = {
        let mut pending = PENDING.lock().unwrap();
        let now = Instant::now();
        for item in pending
            .values()
            .filter(|p| now.duration_since(p.started) < Duration::from_secs(2))
        {
            super::respawn::HANDOFF.at(item.started + Duration::from_secs(2));
        }
        let ids: Vec<_> = pending
            .iter()
            .filter(|(_, p)| p.started.elapsed() >= Duration::from_secs(2))
            .map(|(id, _)| id.clone())
            .collect();
        ids.into_iter()
            .filter_map(|id| pending.remove(&id).map(|p| (id, p)))
            .collect()
    };
    for (id, p) in expired {
        if !p.counts() {
            // Nothing it sends arrives: kept, it would look alive on the screen.
            super::startup_log(format!(
                "[wv:state-handoff-failed] view={} token={} dead-page-replaced",
                serde_json::json!(id),
                p.token
            ));
            finish(&id, p);
            continue;
        }
        super::startup_log(format!(
            "[wv:state-handoff-failed] view={} token={} answered={} renderer-retained",
            serde_json::json!(id),
            p.token,
            p.answered
        ));
        if super::browsers::token(&id) == Some(p.incarnation) {
            cancel(&id, p.incarnation, p.token);
        }
    }
}

#[cfg(test)]
#[path = "handoff_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "handoff_close_tests.rs"]
mod close_tests;
