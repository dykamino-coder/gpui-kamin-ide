//! What stays when the person goes in and out of the mode: the pages of the
//! chats. Each chat opens when its own page is ready.

use super::Zen;
use super::arrivals::PATIENCE;
use super::places::Place;
use crate::host::webview_documents::{CHAT_VIEW_ID, chat_of, chat_view_of, has_html};
use crate::root::RootView;
use crate::web::{PanelLoad, held, outdated};
use gpui::prelude::*;
use gpui::{AnyElement, FontWeight, div, px};
use kamin_theme::Palette;
use std::time::{Duration, Instant};

/// The pages wait this long for the next visit. They draw nothing meanwhile.
const KEEP: Duration = Duration::from_secs(30 * 60);

fn ready(view: &str) -> bool {
    has_html(view) && crate::web::panel_load(view) == PanelLoad::Ready
}

impl Zen {
    pub(super) fn forget_dead_pages(&mut self) {
        self.there
            .retain(|view, page| held::page(view).as_ref() == Some(page));
    }

    /// Keep the nearest visited pages on either side. After a jump the
    /// last screen can be farther away than one visited earlier.
    pub(super) fn scroll_pages(&mut self, next: Vec<String>) {
        let mut left = self
            .seen
            .iter()
            .chain(&self.warm)
            .filter(|id| !next.contains(id) && !self.waits_to_start(id))
            .cloned()
            .collect::<Vec<_>>();
        let spare = self.budget.behind(next.len());
        if left.len() > spare {
            let position = |view: &String| {
                let chat = chat_of(view)?;
                self.stand.iter().position(|(id, _)| id == chat)
            };
            let screen: Vec<_> = next.iter().filter_map(position).collect();
            left.sort_by_cached_key(|view| {
                position(view)
                    .and_then(|i| screen.iter().map(|j| i.abs_diff(*j)).min())
                    .unwrap_or(usize::MAX)
            });
            left.truncate(spare);
        }
        self.warm = left;
        self.seen = next;
    }

    fn retained(&self, shown: bool, active: Option<&str>) -> Vec<String> {
        if shown {
            let mut pages = self.warm.clone();
            if let Some(chat) = self.typing.as_deref() {
                pages.push(chat_view_of(chat));
            }
            return pages;
        }
        if self.left.is_some_and(|at| at.elapsed() >= KEEP) {
            return Vec::new();
        }
        let first = active.map(chat_view_of).filter(|id| self.seen.contains(id));
        first
            .iter()
            .chain(self.seen.iter().filter(|id| Some(*id) != first.as_ref()))
            .chain(&self.warm)
            .filter(|id| self.all.contains(id) && !self.waits_to_start(id))
            .take(self.budget.workspace())
            .cloned()
            .collect()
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
    pub(super) fn zen_grace(&mut self, on: bool, cx: &mut gpui::Context<Self>) {
        self.zen.left = (!on).then(Instant::now);
        if !on && self.zen.console {
            // A page that nobody sees takes its console apart.
            self.zen.there.clear();
        }
        self.zen.expiry = (!on).then(|| {
            let settled = cx.background_executor().timer(PATIENCE);
            let timer = cx.background_executor().timer(KEEP);
            cx.spawn(async move |view, cx| {
                settled.await;
                let _ = view.update(cx, |_, cx| cx.notify());
                timer.await;
                let _ = view.update(cx, |view, _| view.sync_web_visibility());
            })
        });
    }

    /// The panel has its picture from before the chats stood here: its bare ground
    /// stays until the page has caught up. The chat has a cover of its own.
    pub(crate) fn zen_left_behind(&self, view: &str) -> bool {
        let back = self.zen.left.filter(|_| !self.zen.on);
        view != CHAT_VIEW_ID
            && back.is_some_and(|at| at.elapsed() < PATIENCE)
            && outdated::shows_old(view)
    }

    /// Closing a chat forgets the view. Crossing the cache limit only lets
    /// Chromium suspend it after a final state handoff.
    pub(crate) fn zen_pages(&mut self, shown: bool) -> (Vec<String>, Vec<String>) {
        if !shown && !self.zen.all.is_empty() {
            // On the way in a page catches up as what it will be seen as.
            let coming = self.zen_passage_pages();
            for view in &self.zen.all {
                let console = self.zen.console && coming.contains(view);
                crate::web::page_head::console(view, console);
            }
            let open: Vec<String> = self
                .sessions
                .iter()
                .flat_map(|snap| &snap.sessions)
                .filter(|session| session.open)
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
        let active = self
            .sessions
            .as_ref()
            .and_then(|s| s.active_session_id.as_deref());
        (seen, self.zen.retained(shown, active))
    }

    pub(super) fn zen_keeps(&mut self, kept: Vec<String>) {
        for view in std::mem::replace(&mut self.zen.all, kept) {
            if !self.zen.all.contains(&view) {
                crate::web::page_head::console(&view, false);
                crate::ui::orb::silent(&view, false);
                self.zen.warm.retain(|id| id != &view);
                self.zen.there.remove(&view);
                self.zen.late.remove(&view);
                crate::host::connect::forget_dynamic_webview(&view);
            }
        }
    }
}

/// Stands on one chat until it is there: its name and the `line` of its colour
/// are where the page has them.
pub(super) fn cover(
    view: &str,
    name: String,
    line: Option<AnyElement>,
    (opacity, waited): (f32, Duration),
    p: &'static Palette,
) -> AnyElement {
    // The sign goes with the cover, unless the panel under it goes on with it.
    let goes = ready(view) || crate::web::panel_load(view) == PanelLoad::Failed;
    let shown = if goes { opacity } else { 1.0 };
    crate::ui::webview_body::panel_overlay()
        .rounded(px(kamin_metrics::panel_body_radius()))
        .opacity(opacity)
        .child(crate::backdrop::panel_ground(p))
        .children(line)
        .child(
            div()
                .relative()
                .h(px(kamin_metrics::PANEL_HEAD))
                .pl(px(super::head::NAME))
                .pr(px(super::head::AFTER_NAME))
                .flex()
                .items_center()
                .text_size(px(kamin_metrics::FS_SM))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(crate::colors::rgba(p.text_primary))
                .child(
                    div()
                        .debug_selector(|| "cover-name".into())
                        .min_w_0()
                        .truncate()
                        .child(name),
                ),
        )
        .children(
            (waited >= kamin_metrics::WAIT_QUIET).then(|| crate::ui::orb::orb(view, waited, shown)),
        )
        .into_any_element()
}

#[cfg(test)]
#[path = "stay_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "keys_tests.rs"]
mod keys;
