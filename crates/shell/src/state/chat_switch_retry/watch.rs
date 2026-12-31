//! A cover can outlive the keyboard's wait, including across a page reload.
//! Only the window accepting a receipt ends this wait. No polling at rest.
use crate::host::shown::{Confirmation, shows_session};
use crate::host_link::ShellEvent;
use crate::root::RootView;
use gpui::Context;
use std::time::Duration;

impl RootView {
    /// After setActive (including Retry), or on return from Zen without a click.
    /// If a selection is in flight its eventual answer starts the check.
    pub(crate) fn watch_chat_cover(&self, cx: &mut Context<Self>) {
        self.watch_with(cx, |chat| smol::unblock(move || shows_session(&chat)));
    }

    fn watch_with<F: Future<Output = bool>>(
        &self,
        cx: &mut Context<Self>,
        mut ask: impl FnMut(String) -> F + 'static,
    ) {
        let (Some((start, None)), Some(chat)) = (self.chat_cover, self.cover_target.clone()) else {
            return;
        };
        if !self.session_select.idle() {
            return;
        }
        let generation = self.session_select.generation;
        let clock = cx.background_executor().clone();
        cx.spawn(async move |view, cx| {
            let waiting = |root: &Self| {
                root.chat_cover == Some((start, None))
                    && root.session_select.generation == generation
                    && root.cover_target.as_deref() == Some(chat.as_str())
            };
            let mut delay = Duration::from_millis(100);
            let mut refreshed = false;
            while view.update(cx, |root, _| waiting(root)).unwrap_or(false) {
                // The first page may not exist yet. A positive answer can
                // also arrive from a replacement, even after the RPC ended.
                // Never transfer an old answer to the new document.
                let proof = Confirmation::query(&chat);
                if ask(chat.clone()).await {
                    let retry = view.update(cx, |root, cx| {
                        if !waiting(root) {
                            return false;
                        }
                        if let Some(proof) = proof {
                            root.apply(ShellEvent::ChatBound(proof), cx);
                        }
                        if !waiting(root) {
                            cx.notify();
                            return false;
                        }
                        true
                    });
                    if !retry.unwrap_or(false) {
                        return;
                    }
                    // A replacement may have answered already. Check it once
                    // immediately, without spinning if no document appears.
                    if !refreshed {
                        refreshed = true;
                        continue;
                    }
                }
                clock.timer(delay).await;
                delay = (delay * 2).min(Duration::from_secs(1));
            }
        })
        .detach();
    }
}

#[cfg(test)]
mod tests;
