//! The Zen mode: every open chat on screen at once, instead of the panels.
//! Each chat is a page of its own that shows this one chat for good
//! (`chat-views.ts` of the Bridge names it), so what is typed in it cannot go to
//! another. The canvas moves finished pictures of the pages.

mod canvas;
mod head;
mod hold;
mod lane;
mod order;
mod places;

use crate::events::ZenEvent;
use crate::host_link::ShellEvent;
use crate::root::RootView;
use gpui::{Context, ScrollHandle, point, px};
use hold::{Held, Slides};
use places::Place;

#[derive(Default)]
pub(crate) struct Zen {
    pub on: bool,
    scroll: ScrollHandle,
    /// The sessions in the order the person gave them.
    order: Vec<String>,
    /// Where each open chat stands on the canvas, as last drawn.
    stand: Vec<(String, Place)>,
    /// The views of the chats on the screen, and of all of them.
    seen: Vec<String>,
    all: Vec<String>,
    slides: Slides,
    /// The head of a chat or the lane under the pressed button.
    held: Option<Held>,
    /// The active chat of the last frame: another one is brought on the screen.
    front: Option<String>,
    /// The next frame brings this chat on the screen; it gets the keyboard
    /// when the person chose it.
    reveal: Option<(String, bool)>,
    /// The size the canvas was laid out for.
    size: (f32, f32),
}

impl Zen {
    /// The mode as it was when the program was closed.
    pub(crate) fn saved() -> Self {
        Self {
            on: crate::layout_store::load_raw_key("zen") == Some(serde_json::Value::Bool(true)),
            order: crate::layout_store::load_string_list("zenOrder"),
            ..Default::default()
        }
    }

    /// (on the screen, kept): what the pages are told of it.
    pub(crate) fn views(&self) -> (Vec<String>, Vec<String>) {
        (self.seen.clone(), self.all.clone())
    }

    fn scrolled(&self) -> f32 {
        -f32::from(self.scroll.offset().y)
    }

    fn scroll_to(&self, y: f32) {
        self.scroll.set_offset(point(px(0.), px(-y.max(0.0))));
    }
}

impl RootView {
    pub(crate) fn change_zen(&mut self, event: ZenEvent, cx: &mut Context<Self>) {
        match event {
            ZenEvent::Toggle => self.set_zen(!self.zen.on, cx),
            ZenEvent::Pick(id) => {
                if self.active_session() != Some(&id) {
                    self.apply_sessions(ShellEvent::ActivateSession(id.clone()), cx);
                }
                // It is under the pointer: the canvas stays where it is.
                self.zen.reveal = None;
                self.zen.front = Some(id);
            }
            ZenEvent::Alone(id) => {
                self.set_zen(false, cx);
                if self.active_session() != Some(&id) {
                    self.apply_sessions(ShellEvent::ActivateSession(id), cx);
                }
            }
        }
    }

    fn active_session(&self) -> Option<&String> {
        self.sessions.as_ref()?.active_session_id.as_ref()
    }

    /// This chat was chosen in the strip or elsewhere outside of the canvas.
    pub(crate) fn zen_front(&mut self, id: &str) {
        self.zen.reveal = Some((id.to_owned(), true));
    }

    /// Whether the page of the usual layout shows the active chat.
    fn usual_page_follows(&self) -> bool {
        let shows = self.sessions.as_ref().is_some_and(|snap| {
            snap.sessions
                .iter()
                .find(|session| Some(&session.id) == snap.active_session_id.as_ref())
                .and_then(|session| session.metadata.as_ref()?.get("bridgeShowing")?.as_bool())
                .unwrap_or(false)
        });
        shows && !self.cover_expect_fresh
    }

    fn set_zen(&mut self, on: bool, cx: &mut Context<Self>) {
        if self.zen.on == on {
            return;
        }
        let active = self.active_session().cloned();
        if !on && active.is_some() {
            // The person goes on typing in the same chat, as on the way in.
            self.pending_keyboard_view =
                Some(crate::host::webview_documents::CHAT_VIEW_ID.to_owned());
        }
        self.zen.on = on;
        self.zen.held = None;
        if on {
            self.zen.front = None;
            self.chat_cover = None;
        } else if active.is_some() && !self.usual_page_follows() {
            // It is told already, and shows another chat until it has this one.
            self.chat_cover = Some((std::time::Instant::now(), None));
            self.reset_cover_retry();
            self.cover_target = active;
            self.schedule_loader_tick(cx);
        }
        crate::layout_store::save_patch(serde_json::json!({ "zen": on }));
    }

    /// Whether the chats stand where the panels are otherwise. Without an open
    /// chat there is nothing to put there.
    pub(crate) fn zen_shown(&self) -> bool {
        self.zen.on
            && !self.cz.customize_open
            && self
                .sessions
                .as_ref()
                .is_some_and(|snap| snap.sessions.iter().any(|session| session.open))
    }
}
