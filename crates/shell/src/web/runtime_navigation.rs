//! Готовность документа определяется его типом, выгружаются только живые экземпляры.
use super::{Phase, Runtime};
use std::time::Instant;
impl<T> Runtime<T> {
    /// Only the first frame after a navigation can change the panel cover.
    /// Ordinary frames need one lookup and no window redraw for the cover.
    pub fn painted(&mut self, id: &str, token: u64, now: Instant) -> bool {
        if self
            .entries
            .get(id)
            .is_none_or(|e| e.frame || e.incarnation != token)
        {
            return false;
        }
        let before = self.panel_load(id);
        self.proof(id, token, false, true, now);
        before != self.panel_load(id)
    }

    pub fn loaded(&mut self, id: &str, token: u64, now: Instant) {
        if !self.current(id, token) {
            return;
        }
        let e = self.entries.get_mut(id).unwrap();
        if e.loaded {
            return;
        }
        crate::web::respawn::RECOVERY.changed();
        e.loaded = true;
        e.started = now;
        if e.external {
            self.proof(id, token, true, false, now);
        }
    }
    // Classify the URL before creation. Only CEF's main-frame OnLoadStart
    // commits a document. Earlier paints can be the empty browser background.
    pub fn target(&mut self, id: &str, url: &str) {
        self.entries.get_mut(id).unwrap().external = !(url.starts_with("http://kamin.localhost/")
            || url.starts_with("https://kamin.localhost/"));
    }
    pub fn navigating(&mut self, id: &str, token: u64, url: &str, now: Instant) {
        if !self.current(id, token) {
            return;
        }
        self.target(id, url);
        let e = self.entries.get_mut(id).unwrap();
        e.committed = true;
        if !e.external {
            e.painted = false;
        }
        e.js = false;
        e.frame = false;
        e.loaded = false;
        e.ready_at = None;
        crate::web::respawn::RECOVERY.changed();
        e.started = now;
        if e.browser.is_some() {
            e.phase = Phase::Loading;
        }
    }
    // Hidden pages can wait indefinitely for their first paint. Restart the
    // deadline on wake even if there was no watchdog pass while asleep.
    pub fn defer_sleeping(&mut self, sleeping: &std::collections::HashSet<String>, now: Instant) {
        for (id, e) in &mut self.entries {
            let asleep = e.phase == Phase::Loading && sleeping.contains(id);
            if std::mem::replace(&mut e.paused, asleep) || asleep {
                e.started = now;
            }
        }
    }

    pub fn reapable(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter(|(_, e)| matches!(e.phase, Phase::Requested | Phase::Loading | Phase::Ready))
            .map(|(id, _)| id.clone())
            .collect()
    }
}

#[cfg(test)]
#[test]
fn hidden_time_does_not_expire_the_first_frame_on_wake() {
    use super::DEADLINE;
    let mut runtime = Runtime::default();
    let start = Instant::now();
    let token = runtime
        .request("chat", "owner", None, false, start)
        .unwrap();
    runtime.created("chat", token, (), start).unwrap();
    runtime.answered("chat", token, start);
    runtime.defer_sleeping(&["chat".into()].into(), start);
    let wake = start + DEADLINE * 4;
    runtime.defer_sleeping(&Default::default(), wake);
    assert!(runtime.overdue(wake).is_empty());
    assert_eq!(
        runtime.overdue(wake + DEADLINE),
        vec![("chat".into(), token)]
    );
}
