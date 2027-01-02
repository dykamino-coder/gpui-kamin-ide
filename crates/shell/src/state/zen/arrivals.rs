//! Admit cold Zen pages in screen order. A chat already on the screen
//! never waits behind a page that is starting.

use super::Zen;
use crate::host::webview_documents::{chat_view_of, has_html};
use crate::web::{PanelLoad, outdated};
use std::time::{Duration, Instant};

/// A page can fail to announce itself. Hand the wait back to its normal
/// panel after this, or sooner if its document has already loaded.
const OPEN_LIMIT: Duration = Duration::from_secs(8);
pub(in crate::state) const PATIENCE: Duration = Duration::from_millis(1500);
// Nine simultaneous first layouts blocked a renderer for hundreds of
// milliseconds on software rendering. Three keep the pipeline occupied.
const PARALLEL: usize = 3;
const FADE: Duration = Duration::from_millis(140);

pub(super) struct Arrival {
    /// The person waits for the chat from here, also while others start first.
    since: Instant,
    began: Option<Instant>,
    loaded: Option<Instant>,
    fading: Option<Instant>,
}

impl Arrival {
    fn new(since: Instant, began: Option<Instant>) -> Self {
        Self {
            since,
            began,
            loaded: None,
            fading: None,
        }
    }

    fn busy(&self, now: Instant, there: bool) -> bool {
        !there
            && self.fading.is_none()
            && self
                .began
                .is_some_and(|at| now.duration_since(at) < OPEN_LIMIT)
            && self
                .loaded
                .is_none_or(|at| now.duration_since(at) < PATIENCE)
    }

    /// The cover of the chat stands, or it is going.
    fn covers(&self, now: Instant) -> bool {
        self.fading
            .is_none_or(|since| now.duration_since(since) < FADE)
    }

    fn veil(&mut self, now: Instant, there: bool, loaded: bool) -> f32 {
        if self.began.is_none() {
            return 1.0;
        }
        if !loaded {
            self.loaded = None;
        } else {
            self.loaded.get_or_insert(now);
        }
        if self.busy(now, there) {
            return 1.0;
        }
        let since = *self.fading.get_or_insert(now);
        (1.0 - now.duration_since(since).as_secs_f32() / FADE.as_secs_f32()).max(0.0)
    }
}

impl Zen {
    /// Its chat stands on the page, and the picture is not from before.
    fn is_here(&self, view: &str) -> bool {
        self.there.contains_key(view) && !outdated::shows_old(view)
    }

    pub(super) fn resume_arrivals(&mut self) {
        self.late
            .retain(|id, _| crate::web::panel_load(id) != PanelLoad::Untracked);
    }

    /// After layout the visible set is known. Resolve the keyboard before
    /// admitting new pages so that a finished chat frees its place this frame.
    pub(super) fn advance_arrivals(&mut self, now: Instant) -> Option<String> {
        if crate::web::unavailable().is_some() {
            self.late.clear();
            return None;
        }
        self.queue_visible(now, crate::web::panel_load);
        let keyboard = self.takes_keys();
        self.start_pages(now);
        keyboard
    }

    // A scroll, resize or drag can bring in another screen before the first
    // three pages have answered. Count those starts even beyond the edge.
    pub(super) fn queue_visible(&mut self, now: Instant, phase: impl Fn(&str) -> PanelLoad) {
        self.late.retain(|id, slot| {
            self.seen.contains(id)
                || (slot.busy(now, self.there.contains_key(id) && !outdated::shows_old(id))
                    && phase(id) != PanelLoad::Untracked)
        });
        for view in &self.seen {
            let load = phase(view);
            // A sleeping page retains its HTML and state. A suspended one
            // needs a new renderer and a new first-frame acknowledgement.
            if load == PanelLoad::Untracked {
                self.there.remove(view);
            }
            if !self.is_here(view) && !self.late.contains_key(view) {
                let running = load != PanelLoad::Untracked;
                self.late
                    .insert(view.clone(), Arrival::new(now, running.then_some(now)));
            }
        }
    }

    /// A new keyboard choice gets the next free place. At entry it goes
    /// alone, so its first layout never waits for the rest of the screen.
    fn start_pages(&mut self, now: Instant) {
        if self.late.is_empty() {
            return;
        }
        let opening = self
            .late
            .iter()
            .filter(|(id, slot)| slot.busy(now, self.is_here(id)))
            .count();
        let mut free = PARALLEL.saturating_sub(opening);
        if free == 0 {
            return;
        }
        let first = self.typing.as_deref().map(chat_view_of);
        if let Some(view) = first.filter(|v| self.seen.contains(v))
            && let Some(slot) = self.late.get_mut(&view)
        {
            slot.began.get_or_insert(now);
            if slot.busy(now, self.there.contains_key(&view)) {
                return;
            }
        }
        for view in &self.seen {
            if free == 0 {
                break;
            }
            if let Some(slot) = self.late.get_mut(view)
                && slot.began.is_none()
            {
                slot.began = Some(now);
                free -= 1;
            }
        }
    }

    pub(super) fn waits_to_start(&self, view: &str) -> bool {
        self.late.get(view).is_some_and(|slot| slot.began.is_none())
    }

    /// Since when the person waits for the chat on the page `view`.
    pub(in crate::state) fn waits_since(&self, view: &str) -> Option<Instant> {
        self.late.get(view).map(|slot| slot.since)
    }

    /// The cover over `view` has the sign of the wait: what is under it has none.
    pub(in crate::state) fn covers(&self, view: &str, now: Instant) -> bool {
        self.late.get(view).is_some_and(|slot| slot.covers(now))
    }

    /// A cover is going: for so short a time the common tick is too rare.
    pub(super) fn uncovers(&self, now: Instant) -> bool {
        let goes = |slot: &Arrival| slot.fading.is_some() && slot.covers(now);
        self.late.values().any(goes)
    }

    pub(super) fn veil(&mut self, view: &str, now: Instant) -> f32 {
        let here = self.is_here(view);
        let Some(wait) = self.late.get_mut(view) else {
            return 0.0;
        };
        let phase = crate::web::panel_load(view);
        let there = here || phase == PanelLoad::Failed;
        let remaining = wait.veil(now, there, phase == PanelLoad::Ready && has_html(view));
        if remaining == 0.0 && here {
            self.late.remove(view);
        }
        remaining
    }
}

#[cfg(test)]
#[path = "arrival_tests.rs"]
mod tests;
