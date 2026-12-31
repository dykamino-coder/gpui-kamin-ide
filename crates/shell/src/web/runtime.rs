//! Автомат экземпляра страницы. Все переходы используют переданное время и поколение;
//! отказ одного владельца не меняет renderer и бюджет соседнего.
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub(super) const DEADLINE: Duration = Duration::from_secs(90);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Phase {
    Requested,
    Loading,
    Ready,
    Retry,
    Failed,
    Suspended,
}

/// The shell times out only a missing renderer. CEF owns the deadline of
/// each actual attempt and the backoff between attempts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PanelLoad {
    Untracked,
    Loading,
    Ready,
    Failed,
}

pub(super) struct Entry<T> {
    pub owner: String,
    pub incarnation: u64,
    pub browser: Option<T>,
    pub phase: Phase,
    pub accelerated: bool,
    pub revision: Option<u64>,
    pub js: bool,
    /// The document its page was served with.
    pub document: Option<u64>,
    pub frame: bool,
    painted: bool,
    pub external: bool,
    /// Time of the last distinct step in this page load.
    pub started: Instant,
    /// Its process is up.
    answered: bool,
    loaded: bool,
    /// Cleared by a successful page even when crash backoff is still in force.
    card: bool,
    paused: bool,
    ready_at: Option<Instant>,
    pub(super) retry_at: Instant,
    attempts: u8,
    #[cfg(debug_assertions)]
    keyed_mutex: Option<bool>,
}

pub(super) struct Runtime<T> {
    pub entries: HashMap<String, Entry<T>>,
    serial: u64,
}
impl<T> Default for Runtime<T> {
    fn default() -> Self {
        Self {
            entries: HashMap::new(),
            serial: 0,
        }
    }
}
impl<T> Runtime<T> {
    pub fn panel_load(&self, id: &str) -> PanelLoad {
        let Some(e) = self.entries.get(id) else {
            return PanelLoad::Untracked;
        };
        match e.phase {
            Phase::Suspended => PanelLoad::Untracked,
            Phase::Ready => PanelLoad::Ready,
            // A site can stream indefinitely. Keep the address bar and the
            // last frame usable during subsequent navigations too.
            Phase::Loading if e.external && e.painted => PanelLoad::Ready,
            // The card stays while it is tried again behind it.
            _ if e.card => PanelLoad::Failed,
            _ => PanelLoad::Loading,
        }
    }
    pub fn current(&self, id: &str, incarnation: u64) -> bool {
        self.entries.get(id).is_some_and(|e| {
            e.incarnation == incarnation
                && matches!(e.phase, Phase::Requested | Phase::Loading | Phase::Ready)
        })
    }
    pub fn request(
        &mut self,
        id: &str,
        owner: &str,
        revision: Option<u64>,
        software: bool,
        now: Instant,
    ) -> Option<u64> {
        if let Some(e) = self.entries.get(id) {
            if e.owner != owner
                || matches!(e.phase, Phase::Requested | Phase::Loading | Phase::Ready)
                || (e.phase != Phase::Suspended && now < e.retry_at)
            {
                return None;
            }
        }
        self.serial += 1;
        super::respawn::VIEWS.changed();
        let token = self.serial;
        let e = self.entries.entry(id.into()).or_insert_with(|| Entry {
            owner: owner.into(),
            incarnation: token,
            browser: None,
            phase: Phase::Requested,
            accelerated: !software,
            revision,
            js: false,
            document: None,
            frame: false,
            painted: false,
            external: false,
            started: now,
            answered: false,
            loaded: false,
            card: false,
            paused: false,
            ready_at: None,
            retry_at: now,
            attempts: 0,
            #[cfg(debug_assertions)]
            keyed_mutex: None,
        });
        e.incarnation = token;
        e.phase = Phase::Requested;
        e.paused = false;
        e.answered = false;
        e.loaded = false;
        e.started = now;
        e.revision = revision;
        e.document = None;
        e.js = false;
        e.frame = false;
        e.painted = false;
        e.ready_at = None;
        #[cfg(debug_assertions)]
        {
            e.keyed_mutex = None;
        }
        Some(token)
    }
    pub fn created(&mut self, id: &str, token: u64, browser: T, now: Instant) -> Result<(), T> {
        if !self.current(id, token) || self.entries[id].browser.is_some() {
            return Err(browser);
        }
        let e = self.entries.get_mut(id).unwrap();
        super::respawn::VIEWS.changed();
        e.browser = Some(browser);
        e.started = now;
        e.phase = if e.js && e.frame {
            e.ready_at = Some(now);
            Phase::Ready
        } else {
            Phase::Loading
        };
        if e.phase == Phase::Ready {
            e.card = false;
        }
        Ok(())
    }
    pub fn answered(&mut self, id: &str, token: u64, now: Instant) -> Option<Duration> {
        if !self.current(id, token) {
            return None;
        }
        let e = self.entries.get_mut(id)?;
        if std::mem::replace(&mut e.answered, true) {
            return None;
        }
        super::respawn::RECOVERY.changed();
        Some(now.saturating_duration_since(std::mem::replace(&mut e.started, now)))
    }
    pub fn proof(&mut self, id: &str, token: u64, js: bool, frame: bool, now: Instant) {
        if !self.current(id, token) {
            return;
        }
        let e = self.entries.get_mut(id).unwrap();
        if !e.answered || (js && !e.js) || (frame && !e.frame) {
            super::respawn::RECOVERY.changed();
            e.started = now;
        }
        e.answered = true;
        e.js |= js;
        e.frame |= frame;
        e.painted |= frame;
        if e.external && frame {
            e.card = false;
        }
        if e.browser.is_some() && e.js && e.frame && e.phase != Phase::Ready {
            e.phase = Phase::Ready;
            e.ready_at = Some(now);
            e.card = false;
        }
    }
    pub fn suspend(&mut self, id: &str) -> Option<T> {
        self.serial += 1;
        let e = self.entries.get_mut(id)?;
        e.incarnation = self.serial;
        if !matches!(e.phase, Phase::Failed | Phase::Retry) {
            e.phase = Phase::Suspended;
        }
        e.browser.take()
    }
    pub fn dispose(&mut self, id: &str) -> Option<T> {
        self.entries.remove(id)?.browser
    }
    #[cfg(debug_assertions)]
    pub fn observe_keyed_mutex(&mut self, id: &str, present: bool) -> bool {
        let Some(e) = self.entries.get_mut(id) else {
            return false;
        };
        if !matches!(e.phase, Phase::Requested | Phase::Loading | Phase::Ready) {
            return false;
        }
        e.keyed_mutex.replace(present) != Some(present)
    }
    // Observation must preserve the OLD renderer address until its final snapshot arrives.
    pub fn changed(&self, id: &str, revision: Option<u64>, _now: Instant) -> bool {
        self.entries.get(id).is_some_and(|e| e.revision != revision)
    }
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "respawn_tests.rs"]
mod recovery_tests;

#[cfg(all(test, debug_assertions))]
#[path = "runtime_observation_tests.rs"]
mod observation_tests;

#[cfg(test)]
#[path = "runtime_late_tests.rs"]
mod late_tests;

#[path = "runtime_retry.rs"]
mod retry;

#[path = "runtime_navigation.rs"]
mod navigation;
