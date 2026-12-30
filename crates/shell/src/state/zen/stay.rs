//! What stays when the person goes in and out of the mode: the pages of the
//! chats. Each chat opens when its own page is ready.

use super::Zen;
use super::places::Place;
use crate::host::webview_documents::{chat_view_of, has_html};
use crate::root::RootView;
use crate::web::PanelLoad;
use gpui::prelude::*;
use gpui::{AnyElement, FontWeight, div, px};
use kamin_theme::Palette;
use std::time::{Duration, Instant};

/// The pages wait this long for the next visit. They draw nothing meanwhile.
const KEEP: Duration = Duration::from_secs(30 * 60);
/// A page can fail to announce itself. Hand the wait back to its normal
/// panel after this, or sooner if its document has already loaded.
const OPEN_LIMIT: Duration = Duration::from_secs(8);
const PATIENCE: Duration = Duration::from_millis(1500);
const FADE: Duration = Duration::from_millis(140);

pub(super) struct Arrival {
    began: Instant,
    loaded: Option<Instant>,
    fading: Option<Instant>,
}

impl Arrival {
    fn new(now: Instant) -> Self {
        Self {
            began: now,
            loaded: None,
            fading: None,
        }
    }

    fn veil(&mut self, now: Instant, there: bool, loaded: bool) -> f32 {
        if !loaded {
            self.loaded = None;
        } else {
            self.loaded.get_or_insert(now);
        }
        if !there
            && self.fading.is_none()
            && now.duration_since(self.began) < OPEN_LIMIT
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

fn ready(view: &str) -> bool {
    has_html(view)
        && matches!(
            crate::web::panel_load(view),
            PanelLoad::Ready | PanelLoad::Failed
        )
}

impl Zen {
    pub(super) fn begin_arrivals(&mut self, now: Instant) {
        self.late.clear();
        if crate::web::unavailable().is_some() {
            return;
        }
        for view in &self.seen {
            if !self.there.contains(view) {
                self.late.insert(view.clone(), Arrival::new(now));
            }
        }
    }

    /// Let the chat with the keyboard start alone, for at most one quiet
    /// interval. Keep the other cards in place. Already open pages never wait.
    pub(super) fn waits_to_start(&self, view: &str, session: &str) -> bool {
        let Some(wait) = self.late.get(view) else {
            return false;
        };
        let Some(first) = self.typing.as_deref() else {
            return false;
        };
        session != first
            && wait.began.elapsed() < kamin_metrics::WAIT_QUIET
            && self.late.contains_key(&chat_view_of(first))
            && !has_html(view)
    }

    pub(super) fn veil(&mut self, view: &str, now: Instant) -> f32 {
        let Some(wait) = self.late.get_mut(view) else {
            return 0.0;
        };
        let phase = crate::web::panel_load(view);
        let there = self.there.contains(view) || phase == PanelLoad::Failed;
        let remaining = wait.veil(now, there, phase == PanelLoad::Ready && has_html(view));
        if remaining == 0.0 {
            self.late.remove(view);
        }
        remaining
    }

    /// The chat that gets the keyboard, once its page can take it: a page is
    /// loaded before its chat and the part for writing stand on it.
    pub(super) fn takes_keys(&mut self) -> Option<String> {
        let view = chat_view_of(self.typing.as_ref()?);
        if !self.seen.contains(&view) || !ready(&view) {
            return None;
        }
        if self.drawn.as_ref().is_none_or(|(of, _)| *of != view) {
            self.drawn = Some((view.clone(), Instant::now()));
        }
        let late = |(_, at): &(String, Instant)| at.elapsed() > PATIENCE;
        if !self.there.contains(&view) && !self.drawn.as_ref().is_some_and(late) {
            return None;
        }
        self.typing = None;
        self.drawn = None;
        Some(view)
    }

    /// The page is loaded and its chat is not there yet.
    pub(super) fn keys_wait(&self) -> bool {
        self.typing.is_some() && self.drawn.is_some()
    }
}

impl Place {
    /// Whether the person sees the chat: at least half of what fits.
    pub(super) fn seen(&self, at: f32, height: f32) -> bool {
        let shown = (self.y + self.h).min(at + height) - self.y.max(at);
        shown * 2.0 >= self.h.min(height)
    }
}

impl RootView {
    /// The pages to draw and the pages to keep. A page goes with its chat, and
    /// all of them when the mode was not used for long.
    pub(crate) fn zen_pages(&mut self, shown: bool) -> (Vec<String>, Vec<String>) {
        if !shown && !self.zen.all.is_empty() {
            for view in &self.zen.all {
                crate::web::page_head::console(view, false);
            }
            let late = self.zen.left.is_some_and(|at| at.elapsed() > KEEP);
            let open: Vec<String> = self
                .sessions
                .iter()
                .flat_map(|snap| &snap.sessions)
                .filter(|session| session.open && !late)
                .map(|session| chat_view_of(&session.id))
                .filter(|view| self.zen.all.contains(view))
                .collect();
            self.zen_keeps(open);
        }
        let seen = if shown {
            self.zen.seen.clone()
        } else {
            Vec::new()
        };
        (seen, self.zen.all.clone())
    }

    pub(super) fn zen_keeps(&mut self, kept: Vec<String>) {
        for view in std::mem::replace(&mut self.zen.all, kept) {
            if !self.zen.all.contains(&view) {
                crate::web::page_head::console(&view, false);
                self.zen.there.remove(&view);
                self.zen.late.remove(&view);
                crate::host::connect::forget_dynamic_webview(&view);
            }
        }
    }
}

/// Stands on one chat until it is there: its name is where the page has it.
pub(super) fn cover(name: String, opacity: f32, p: &'static Palette) -> AnyElement {
    crate::ui::webview_body::panel_overlay()
        .rounded(px(kamin_metrics::panel_body_radius()))
        .opacity(opacity)
        .child(crate::backdrop::panel_ground(p))
        .child(
            div()
                .relative()
                .h(px(kamin_metrics::PANEL_HEAD))
                .pl(px(super::head::NAME))
                .flex()
                .items_center()
                .text_size(px(kamin_metrics::FS_SM))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(crate::colors::rgba(p.text_primary))
                .child(name.clone()),
        )
        .child(
            div()
                .absolute()
                .inset_0()
                .flex()
                .items_center()
                .justify_center()
                .child(crate::ui::waiting::waiting(
                    gpui::SharedString::from(format!("zenwait:{name}")),
                    22.0,
                    crate::colors::rgba(p.text_muted),
                )),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_ready_chat_does_not_wait_for_another() {
        let now = Instant::now();
        let mut quick = Arrival::new(now);
        let mut slow = Arrival::new(now);
        assert_eq!(quick.veil(now, true, true), 1.0);
        assert_eq!(quick.veil(now + FADE, true, true), 0.0);
        assert_eq!(slow.veil(now + FADE, false, true), 1.0);
        assert_eq!(slow.veil(now + FADE + PATIENCE, false, true), 1.0);
        assert_eq!(slow.veil(now + FADE * 2 + PATIENCE, false, true), 0.0);
    }

    #[test]
    fn a_chat_counts_as_seen_when_half_of_what_fits_is_on_the_screen() {
        let at = |y, h| Place {
            x: 0.0,
            y,
            w: 400.0,
            h,
        };
        assert!(at(0.0, 400.0).seen(150.0, 1000.0));
        assert!(!at(0.0, 400.0).seen(250.0, 1000.0));
        assert!(at(900.0, 1500.0).seen(400.0, 1000.0));
        assert!(!at(1200.0, 1500.0).seen(400.0, 1000.0));
    }
}
