//! What stays when the person goes in and out of the mode: the pages of the
//! chats. The first visit opens them all at once.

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
/// The first visit shows the chats together, but no later than this.
const TOGETHER: Duration = Duration::from_secs(8);
/// A chat may have to wait for its server: with its page there it is shown so.
const PATIENCE: Duration = Duration::from_millis(1500);
const FADE: Duration = Duration::from_millis(140);
/// The first visit: the chats come together and not one after another.
#[derive(Clone, Copy, Default)]
pub(super) enum Arrival {
    #[default]
    Over,
    Began(Instant),
    /// Everything on the screen is there since.
    There(Instant),
}

fn ready(view: &str) -> bool {
    has_html(view)
        && matches!(
            crate::web::panel_load(view),
            PanelLoad::Ready | PanelLoad::Failed
        )
}

impl Zen {
    pub(super) fn covered(&mut self, comes: bool) -> f32 {
        if crate::web::unavailable().is_some() {
            // No page will come: each chat says why.
            self.arrival = Arrival::Over;
            return 0.0;
        }
        let there = |view: &String| {
            self.there.contains(view) || crate::web::panel_load(view) == PanelLoad::Failed
        };
        if comes {
            let missing = self.seen.iter().filter(|view| !there(view));
            self.late = missing.cloned().collect();
        }
        let all = self.late.iter().all(there);
        self.loaded = if self.late.iter().all(|view| ready(view)) {
            self.loaded.or_else(|| Some(Instant::now()))
        } else {
            None
        };
        let waits = !all && self.loaded.is_none_or(|at| at.elapsed() < PATIENCE);
        match self.arrival {
            Arrival::Over => 0.0,
            Arrival::Began(at) if waits && at.elapsed() < TOGETHER => 1.0,
            // On a later visit nothing was missing: there is nothing to cover.
            Arrival::Began(_) if all && comes => {
                self.arrival = Arrival::Over;
                0.0
            }
            Arrival::Began(at) => {
                let (chats, ms) = (self.late.len(), at.elapsed().as_millis());
                eprintln!("[zen] opened chats={chats} all={all} ms={ms}");
                self.arrival = Arrival::There(Instant::now());
                1.0
            }
            Arrival::There(at) if at.elapsed() < FADE => {
                1.0 - at.elapsed().as_secs_f32() / FADE.as_secs_f32()
            }
            Arrival::There(_) => {
                self.arrival = Arrival::Over;
                0.0
            }
        }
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
                crate::host::connect::forget_dynamic_webview(&view);
            }
        }
    }
}

/// Stands on a chat until all of them are there: its name is where the page has it.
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
