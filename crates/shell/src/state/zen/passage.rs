//! The way between the panels and the canvas. A page that missed something while
//! nobody saw it still has its old picture in the window. It gets what it missed
//! first, behind what is on the screen, and then everything changes at once.

use crate::host::webview_documents::{CHAT_VIEW_ID, chat_view_of};
use crate::host_link::ShellEvent;
use crate::root::RootView;
use crate::web::{held, outdated};
use gpui::{Context, Task};
use std::time::Duration;

/// A press answers within this. A page that is not ready by then stands under
/// its cover (`arrivals.rs`) and holds up no other.
const LIMIT: Duration = Duration::from_millis(150);

pub(super) struct Passage {
    on: bool,
    /// The chat the person wants alone.
    alone: Option<String>,
    /// The pages that are still behind.
    pages: Vec<String>,
    _limit: Task<()>,
}

impl RootView {
    /// The side the person has chosen: the buttons show it at once.
    pub(crate) fn zen_wanted(&self) -> bool {
        let passage = self.zen.passage.as_ref();
        passage.map_or_else(|| self.zen_shown(), |passage| passage.on)
    }

    /// On the way back every panel catches up behind the chats. Only the chat is
    /// waited for.
    pub(crate) fn zen_leaves(&self) -> bool {
        (self.zen.passage.as_ref()).is_some_and(|passage| !passage.on)
    }

    /// The pages that catch up before they come on the screen.
    pub(crate) fn zen_passage_pages(&self) -> Vec<String> {
        let passage = self.zen.passage.as_ref();
        passage.map_or_else(Vec::new, |passage| passage.pages.clone())
    }

    pub(super) fn zen_goes(&mut self, on: bool, alone: Option<String>, cx: &mut Context<Self>) {
        // Another press: the one before is done with.
        self.zen_arrives(cx);
        let pages: Vec<String> = match (self.zen.on == on, on) {
            (true, _) => Vec::new(),
            (_, true) => self.zen.seen.clone(),
            (_, false) => vec![CHAT_VIEW_ID.to_owned()],
        };
        let old = |view: &String| outdated::shows_old(view);
        let pages: Vec<String> = pages.into_iter().filter(old).collect();
        if pages.is_empty() {
            self.zen_turns_to(on, alone, cx);
            return;
        }
        if on && let Some(chat) = self.active_session() {
            // What is typed since the press is for the page that comes.
            held::begin(&chat_view_of(chat), chat);
        }
        let limit = cx.background_executor().timer(LIMIT);
        self.zen.passage = Some(Passage {
            on,
            alone,
            pages,
            _limit: cx.spawn(async move |view, cx| {
                limit.await;
                let _ = view.update(cx, |root, cx| root.zen_arrives(cx));
            }),
        });
        self.sync_web_visibility();
        cx.notify();
    }

    pub(super) fn zen_page_is_current(&mut self, view: &str, cx: &mut Context<Self>) {
        if let Some(passage) = self.zen.passage.as_mut() {
            passage.pages.retain(|id| id != view);
            if passage.pages.is_empty() {
                self.zen_arrives(cx);
            }
        }
        // It may stand on the canvas already, under its cover.
        cx.notify();
    }

    fn zen_arrives(&mut self, cx: &mut Context<Self>) {
        if let Some(passage) = self.zen.passage.take() {
            self.zen_turns_to(passage.on, passage.alone, cx);
        }
    }

    fn zen_turns_to(&mut self, on: bool, alone: Option<String>, cx: &mut Context<Self>) {
        if on {
            self.cz.customize_open = false;
        }
        self.set_zen(on, cx);
        if let Some(id) = alone
            && self.active_session() != Some(&id)
        {
            self.apply_sessions(ShellEvent::ActivateSession(id), cx);
        }
        cx.notify();
    }
}

#[cfg(test)]
#[path = "passage_tests.rs"]
mod tests;
