//! Admit cold Zen pages in screen order. A chat already on the screen
//! never waits behind a page that is starting.

use super::Zen;
use crate::host::webview_documents::{chat_view_of, has_html};
use crate::web::PanelLoad;
use std::time::{Duration, Instant};

/// A page can fail to announce itself. Hand the wait back to its normal
/// panel after this, or sooner if its document has already loaded.
const OPEN_LIMIT: Duration = Duration::from_secs(8);
pub(super) const PATIENCE: Duration = Duration::from_millis(1500);
// Nine simultaneous first layouts blocked a renderer for hundreds of
// milliseconds on software rendering. Three keep the pipeline occupied.
const PARALLEL: usize = 3;
const FADE: Duration = Duration::from_millis(140);

pub(super) struct Arrival {
    began: Option<Instant>,
    loaded: Option<Instant>,
    fading: Option<Instant>,
}

impl Arrival {
    fn new(began: Option<Instant>) -> Self {
        Self {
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
                .is_some_and(|at| now.duration_since(at) < PATIENCE)
    }

    fn veil(&mut self, now: Instant, there: bool, loaded: bool) -> f32 {
        let Some(began) = self.began else { return 1.0 };
        if !loaded {
            self.loaded = None;
        } else {
            self.loaded.get_or_insert(now);
        }
        if !there
            && self.fading.is_none()
            && now.duration_since(began) < OPEN_LIMIT
            && self
                .loaded
                .is_none_or(|at| now.duration_since(at) < PATIENCE)
        {
            return 1.0;
        }
        let since = *self.fading.get_or_insert(now);
        (1.0 - now.duration_since(since).as_secs_f32() / FADE.as_secs_f32()).max(0.0)
    }
}

impl Zen {
    /// After layout the visible set is known. Resolve the keyboard before
    /// admitting new pages so that a finished chat frees its place this frame.
    pub(super) fn advance_arrivals(&mut self, comes: bool, now: Instant) -> Option<String> {
        if comes {
            self.begin_arrivals(now);
        }
        let keyboard = self.takes_keys();
        self.start_pages(now);
        keyboard
    }

    fn begin_arrivals(&mut self, now: Instant) {
        self.late.clear();
        if crate::web::unavailable().is_some() {
            return;
        }
        for view in &self.seen {
            if !self.there.contains_key(view) {
                self.late
                    .insert(view.clone(), Arrival::new(has_html(view).then_some(now)));
            }
        }
    }

    /// Start the chat with the keyboard alone. Refill a place as soon as
    /// its page stands, without waiting for the fade. Even a silent page
    /// stops counting against the limit after PATIENCE.
    fn start_pages(&mut self, now: Instant) {
        if self.late.is_empty() {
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
        let opening = self
            .seen
            .iter()
            .filter(|view| {
                self.late
                    .get(*view)
                    .is_some_and(|slot| slot.busy(now, self.there.contains_key(*view)))
            })
            .count();
        let mut free = PARALLEL.saturating_sub(opening);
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

    pub(super) fn veil(&mut self, view: &str, now: Instant) -> f32 {
        let Some(wait) = self.late.get_mut(view) else {
            return 0.0;
        };
        let phase = crate::web::panel_load(view);
        let there = self.there.contains_key(view) || phase == PanelLoad::Failed;
        let remaining = wait.veil(now, there, phase == PanelLoad::Ready && has_html(view));
        if remaining == 0.0 {
            self.late.remove(view);
        }
        remaining
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_ready_chat_does_not_wait_for_another() {
        let now = Instant::now();
        let mut quick = Arrival::new(Some(now));
        let mut slow = Arrival::new(Some(now));
        assert_eq!(quick.veil(now, true, true), 1.0);
        assert_eq!(quick.veil(now + FADE, true, true), 0.0);
        assert_eq!(slow.veil(now + FADE, false, true), 1.0);
        assert_eq!(slow.veil(now + FADE + PATIENCE, false, true), 1.0);
        assert_eq!(slow.veil(now + FADE * 2 + PATIENCE, false, true), 0.0);
    }

    fn cold() -> Zen {
        let mut zen = Zen::default();
        for id in ["a", "b", "c", "d", "e", "f"] {
            let view = chat_view_of(id);
            zen.seen.push(view.clone());
            zen.late.insert(view, Arrival::new(None));
        }
        zen
    }

    #[test]
    fn chosen_first_even_at_the_end_then_refill_one_at_a_time() {
        let mut zen = cold();
        let now = Instant::now();
        let view = chat_view_of("f");
        zen.typing = Some("f".into());
        zen.start_pages(now);
        assert!(!zen.waits_to_start(&view));
        assert!(zen.waits_to_start(&chat_view_of("a")));
        zen.there.insert(view.clone(), (1, 1));
        zen.late.get_mut(&view).unwrap().veil(now, true, true);
        zen.start_pages(now);
        assert!(!zen.waits_to_start(&chat_view_of("a")));
        assert!(!zen.waits_to_start(&chat_view_of("c")));
        assert!(zen.waits_to_start(&chat_view_of("d")));
        zen.there.insert(chat_view_of("b"), (1, 1));
        zen.start_pages(now + FADE);
        assert!(!zen.waits_to_start(&chat_view_of("d")));
        assert!(zen.waits_to_start(&chat_view_of("e")));
    }

    #[test]
    fn a_new_pick_starts_immediately_and_silent_pages_expire() {
        let mut zen = cold();
        let now = Instant::now();
        zen.typing = Some("a".into());
        zen.start_pages(now);
        zen.typing = Some("e".into());
        zen.start_pages(now);
        assert!(!zen.waits_to_start(&chat_view_of("e")));
        assert!(zen.waits_to_start(&chat_view_of("b")));
        zen.start_pages(now + PATIENCE);
        assert!(!zen.waits_to_start(&chat_view_of("b")));
        assert!(zen.waits_to_start(&chat_view_of("f")));
        zen.start_pages(now + PATIENCE * 2);
        assert!(!zen.waits_to_start(&chat_view_of("f")));
        let last = zen.late.get_mut(&chat_view_of("f")).unwrap();
        assert_eq!(last.veil(now + OPEN_LIMIT, false, false), 1.0);
        assert!(last.fading.is_none());
    }

    #[test]
    fn leaving_the_screen_or_reopening_a_ready_chat_does_not_block_others() {
        let mut zen = cold();
        let now = Instant::now();
        zen.typing = Some("f".into());
        zen.start_pages(now);
        zen.seen.pop();
        zen.start_pages(now);
        assert!(!zen.waits_to_start(&chat_view_of("c")));
        assert!(zen.waits_to_start(&chat_view_of("d")));
        zen.late.clear();
        zen.start_pages(now);
        assert!(!zen.waits_to_start(&chat_view_of("d")));
    }
}
