//! Resolve claims belong to one workspace visit and extension-host generation.

use std::collections::HashMap;
use std::sync::Arc;
#[cfg(test)]
use std::sync::Mutex;

pub(crate) struct PreparedRequest {
    pub(crate) key: String,
    claim: Option<u64>,
}

impl PreparedRequest {
    pub(crate) fn new(id: &str) -> Self {
        // Workspace retirement takes these locks in the same order. There is no
        // gap in which an old key can recreate a claim after its project left.
        super::webview_owner::with_key(id, |key| {
            let claim = super::webview_owner::ViewOwnerKey::parse(&key).and_then(|_| {
                crate::host_link::view_resolution()
                    .lock()
                    .unwrap()
                    .claim(&key)
            });
            Self { key, claim }
        })
    }

    pub(crate) fn run(self, request: impl FnOnce() -> Result<(), String>) {
        if let Some(claim) = self.claim {
            let result = request();
            crate::host_link::view_resolution()
                .lock()
                .unwrap()
                .finish(&self.key, claim, result);
        }
    }
}

#[derive(Default)]
pub(crate) struct ViewResolution {
    next_claim: u64,
    requested: HashMap<String, u64>,
    html: HashMap<String, Arc<str>>,
}

impl ViewResolution {
    pub(crate) fn is_requested(&self, id: &str) -> bool {
        self.requested.contains_key(id)
    }

    pub(crate) fn reset(&mut self) {
        #[cfg(test)]
        trace(format_args!("reset requested={:?}", self.requested));
        self.requested.clear();
        self.html.clear();
    }

    pub(crate) fn forget(&mut self, id: &str) {
        #[cfg(test)]
        trace(format_args!(
            "forget {id} claim={:?}",
            self.requested.get(id)
        ));
        self.requested.remove(id);
        self.html.remove(id);
    }

    fn claim(&mut self, id: &str) -> Option<u64> {
        #[cfg(test)]
        trace(format_args!(
            "claim {id} previous={:?} next={}",
            self.requested.get(id),
            self.next_claim + 1
        ));
        if self.is_requested(id) {
            return None;
        }
        self.next_claim += 1;
        self.requested.insert(id.into(), self.next_claim);
        Some(self.next_claim)
    }

    fn finish(&mut self, id: &str, claim: u64, result: Result<(), String>) {
        #[cfg(test)]
        trace(format_args!(
            "finish {id} attempt={claim} result={result:?} current={:?} html={}",
            self.requested.get(id),
            self.html.contains_key(id)
        ));
        // A late failure cannot retire a new visit's request for the same key.
        // HTML is also proof of success if the RPC response itself timed out.
        if self.requested.get(id) == Some(&claim) && !self.html.contains_key(id) {
            if result.is_err() {
                self.requested.remove(id);
            } else {
                // The RPC ended but its HTML may still be in transit. Keep the
                // claim through the normal wait, then allow an explicit retry.
                self.requested.insert(id.into(), 0);
            }
        }
    }

    pub(crate) fn retry_missing(&mut self, id: &str) {
        if self.requested.get(id) == Some(&0) && !self.html.contains_key(id) {
            self.requested.remove(id);
        }
    }

    #[cfg(test)]
    pub(crate) fn accept_html(&mut self, id: &str, html: &str) -> bool {
        self.accept_shared(id, Arc::from(html))
    }

    pub(crate) fn accept_shared(&mut self, id: &str, html: Arc<str>) -> bool {
        #[cfg(test)]
        trace(format_args!(
            "accept_html {id} previous_claim={:?} bytes={}",
            self.requested.get(id),
            html.len()
        ));
        self.requested.entry(id.into()).or_insert(0);
        if self.html.get(id).is_some_and(|previous| previous == &html) {
            return false;
        }
        self.html.insert(id.into(), html);
        true
    }
}

/// Tests that drive the process-wide host link (client slot, resolve state) run one at a time.
#[cfg(test)]
pub(crate) fn serial_test() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    SHARES_HOST.set(true);
    LOCK.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(test)]
thread_local! {
    static SHARES_HOST: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// A test without `serial_test` has no host: the one in the slot was connected by a
/// test running beside it. The test harness names a test's thread by its path;
/// the threads a test starts are not named so and see the slot.
#[cfg(test)]
pub(crate) fn has_no_host() -> bool {
    let of_a_test = std::thread::current()
        .name()
        .is_some_and(|name| name.contains("::"));
    of_a_test && !SHARES_HOST.get()
}

/// Claim under the lock, then release it before RPC: HTML may arrive during RPC.
#[cfg(test)]
pub(crate) fn request_once(
    state: &Mutex<ViewResolution>,
    id: &str,
    request: impl FnOnce() -> Result<(), String>,
) {
    let Some(claim) = state.lock().unwrap().claim(id) else {
        return;
    };
    let result = request();
    state.lock().unwrap().finish(id, claim, result);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_only_reopens_completed_requests_without_a_page() {
        let mut state = ViewResolution::default();
        let first = state.claim("a").unwrap();
        state.retry_missing("a");
        assert!(state.claim("a").is_none());
        state.finish("a", first, Ok(()));
        assert!(state.claim("a").is_none());
        state.retry_missing("a");
        let second = state.claim("a").unwrap();
        state.finish("a", second, Ok(()));
        state.accept_html("a", "late page");
        state.retry_missing("a");
        assert!(state.claim("a").is_none());
    }

    #[test]
    fn registry_update_burst_before_html_requests_each_view_once() {
        let state = Mutex::new(ViewResolution::default());
        let mut sent = Vec::new();
        for _ in 0..16 {
            for id in ["chat", "plan", "console", "contributed"] {
                request_once(&state, id, || {
                    sent.push(id);
                    Ok(())
                });
            }
        }
        assert_eq!(sent, ["chat", "plan", "console", "contributed"]);
        assert!(state.lock().unwrap().is_requested("chat"));
        state.lock().unwrap().reset();
        request_once(&state, "chat", || {
            sent.push("chat");
            Ok(())
        });
        assert_eq!(sent.len(), 5);
    }

    #[test]
    fn failure_retries_but_late_failure_does_not_clear_new_generation() {
        let state = Mutex::new(ViewResolution::default());
        request_once(&state, "chat", || Err("provider not registered".into()));
        let mut retried = false;
        request_once(&state, "chat", || {
            retried = true;
            state.lock().unwrap().reset();
            request_once(&state, "chat", || Ok(()));
            Err("old child gone".into())
        });
        assert!(retried, "failed request must allow retry");
        request_once(&state, "chat", || panic!("new request was lost"));
    }

    #[test]
    fn late_failure_does_not_clear_new_visit_to_the_same_project() {
        let state = Mutex::new(ViewResolution::default());
        request_once(&state, "chat-A", || {
            state.lock().unwrap().forget("chat-A");
            request_once(&state, "chat-A", || Ok(()));
            Err("retired visit failed".into())
        });
        request_once(&state, "chat-A", || panic!("new visit's claim was lost"));
    }

    #[test]
    fn concurrent_registry_update_does_not_duplicate_in_flight_request() {
        let state = Mutex::new(ViewResolution::default());
        request_once(&state, "chat", || {
            request_once(&state, "chat", || panic!("duplicate in-flight resolve"));
            state.lock().unwrap().accept_html("chat", "first");
            Err("response timed out after HTML".into())
        });
        request_once(&state, "chat", || panic!("HTML proved resolve succeeded"));
    }

    #[test]
    fn identical_html_is_dropped_per_view_until_respawn() {
        let mut state = ViewResolution::default();
        assert!(state.accept_html("chat", "first"));
        assert!(!state.accept_html("chat", "first"));
        assert!(state.accept_html("plan", "first"));
        assert!(state.accept_html("chat", "changed"));
        state.reset();
        assert!(state.accept_html("chat", "changed"));
    }
}

#[cfg(test)]
fn trace(event: std::fmt::Arguments<'_>) {
    super::workspace_test_trace::record(event);
}
