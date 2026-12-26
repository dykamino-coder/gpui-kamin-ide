//! Готовность документа определяется его типом, выгружаются только живые экземпляры.
use super::{Phase, Runtime};
use std::time::Instant;
impl<T> Runtime<T> {
    pub fn loaded(&mut self, id: &str, token: u64, now: Instant) {
        if self.entries.get(id).is_some_and(|e| e.external) {
            self.proof(id, token, true, false, now);
        }
    }
    pub fn navigating(&mut self, id: &str, token: u64, url: &str, now: Instant) {
        if !self.current(id, token) {
            return;
        }
        let e = self.entries.get_mut(id).unwrap();
        e.external = !(url.starts_with("http://kamin.localhost/")
            || url.starts_with("https://kamin.localhost/"));
        e.js = false;
        e.frame = false;
        e.ready_at = None;
        e.started = now;
        if e.browser.is_some() {
            e.phase = Phase::Loading;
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
