//! What stays when the person goes in and out of the mode: the pages of the
//! chats. Each chat opens when its own page is ready.

use super::Zen;
use super::arrivals::PATIENCE;
use super::places::Place;
use crate::host::webview_documents::{chat_view_of, has_html};
use crate::root::RootView;
use crate::web::{PanelLoad, held};
use gpui::prelude::*;
use gpui::{AnyElement, FontWeight, div, px};
use kamin_theme::Palette;
use std::time::{Duration, Instant};

/// The pages wait this long for the next visit. They draw nothing meanwhile.
const KEEP: Duration = Duration::from_secs(30 * 60);

/// A page that failed takes nothing: the keys wait until it was tried again.
fn ready(view: &str) -> bool {
    has_html(view) && crate::web::panel_load(view) == PanelLoad::Ready
}

impl Zen {
    /// A page that was started again has to say anew that its chat is there.
    pub(super) fn forget_dead_pages(&mut self) {
        let same = |view: &String, page: &mut _| held::page(view).as_ref() == Some(page);
        self.there.retain(same);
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
        if !self.there.contains_key(&view) && !self.drawn.as_ref().is_some_and(late) {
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

#[cfg(test)]
#[path = "keys_tests.rs"]
mod keys;
