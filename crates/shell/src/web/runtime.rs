//! Автомат экземпляра страницы. Все переходы используют переданное время и поколение;
//! отказ одного владельца не меняет renderer и бюджет соседнего.
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub(super) const DEADLINE: Duration = Duration::from_secs(12);
const STABLE: Duration = Duration::from_secs(60);
const RETRIES: u8 = 2;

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
    pub notify: bool,
    pub js: bool,
    pub frame: bool,
    pub external: bool,
    pub started: Instant,
    ready_at: Option<Instant>,
    retry_at: Instant,
    attempts: u8,
    #[cfg(debug_assertions)]
    keyed_mutex: Option<bool>,
}

impl<T> Entry<T> {
    pub fn retry_due(&self, now: Instant) -> bool {
        self.phase == Phase::Retry && now >= self.retry_at
    }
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
        match self.entries.get(id).map(|e| e.phase) {
            None | Some(Phase::Suspended) => PanelLoad::Untracked,
            Some(Phase::Requested | Phase::Loading | Phase::Retry) => PanelLoad::Loading,
            Some(Phase::Ready) => PanelLoad::Ready,
            Some(Phase::Failed) => PanelLoad::Failed,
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
                || matches!(
                    e.phase,
                    Phase::Requested | Phase::Loading | Phase::Ready | Phase::Failed
                )
                || (e.phase == Phase::Retry && now < e.retry_at)
            {
                return None;
            }
        }
        self.serial += 1;
        let token = self.serial;
        let e = self.entries.entry(id.into()).or_insert_with(|| Entry {
            owner: owner.into(),
            incarnation: token,
            browser: None,
            phase: Phase::Requested,
            accelerated: !software,
            revision,
            notify: false,
            js: false,
            frame: false,
            external: false,
            started: now,
            ready_at: None,
            retry_at: now,
            attempts: 0,
            #[cfg(debug_assertions)]
            keyed_mutex: None,
        });
        e.incarnation = token;
        e.phase = Phase::Requested;
        e.started = now;
        e.revision = revision;
        e.js = false;
        e.frame = false;
        e.ready_at = None;
        #[cfg(debug_assertions)]
        {
            e.keyed_mutex = None;
        }
        Some(token)
    }
    pub fn created(&mut self, id: &str, token: u64, browser: T, now: Instant) -> Result<bool, T> {
        if !self.current(id, token) || self.entries[id].browser.is_some() {
            return Err(browser);
        }
        let e = self.entries.get_mut(id).unwrap();
        e.browser = Some(browser);
        e.phase = if e.js && e.frame {
            e.ready_at = Some(now);
            Phase::Ready
        } else {
            Phase::Loading
        };
        Ok(std::mem::take(&mut e.notify))
    }
    pub fn proof(&mut self, id: &str, token: u64, js: bool, frame: bool, now: Instant) {
        if !self.current(id, token) {
            return;
        }
        let e = self.entries.get_mut(id).unwrap();
        e.js |= js;
        e.frame |= frame;
        if e.browser.is_some() && e.js && e.frame && e.phase != Phase::Ready {
            e.phase = Phase::Ready;
            e.ready_at = Some(now);
        }
    }
    pub fn failure(&mut self, id: &str, token: u64, now: Instant) -> Option<T> {
        if !self.current(id, token) {
            return None;
        }
        self.serial += 1;
        let e = self.entries.get_mut(id).unwrap();
        if e.ready_at
            .is_some_and(|at| now.saturating_duration_since(at) >= STABLE)
        {
            e.attempts = 0;
        }
        e.incarnation = self.serial;
        e.attempts += 1;
        e.phase = if e.attempts <= RETRIES {
            Phase::Retry
        } else {
            Phase::Failed
        };
        e.retry_at = now + Duration::from_secs(u64::from(e.attempts));
        e.accelerated = false;
        e.js = false;
        e.frame = false;
        e.browser.take()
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
    // Chromium не обязан давать первый кадр, пока вью спит. Создание
    // браузера по-прежнему ограничено сроком даже у скрытой панели.
    pub fn defer_sleeping(&mut self, sleeping: &std::collections::HashSet<String>, now: Instant) {
        for (id, e) in &mut self.entries {
            if e.phase == Phase::Loading && sleeping.contains(id) {
                e.started = now;
            }
        }
    }

    pub fn overdue(&self, now: Instant) -> Vec<(String, u64)> {
        self.entries
            .iter()
            .filter(|(_, e)| {
                matches!(e.phase, Phase::Requested | Phase::Loading)
                    && now.saturating_duration_since(e.started) >= DEADLINE
            })
            .map(|(id, e)| (id.clone(), e.incarnation))
            .collect()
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

#[path = "runtime_navigation.rs"]
mod navigation;
