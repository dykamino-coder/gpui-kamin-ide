//! The ring over the window of the program. That window is whole: what stood
//! behind the ring opens at once, and everything there can be used. Only the
//! ring stays, where the chat is to come, and answers when it is there.

use super::{
    kept,
    place::{moved, notices, place, spot},
    ring::{art::State, tree::Tree},
};
use crate::host::webview_documents::CHAT_VIEW_ID;
use crate::root::RootView;
use gpui::{AsyncApp, Entity, IntoElement, prelude::*};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};
use windows::Win32::Graphics::DirectComposition::{IDCompositionDevice, IDCompositionVisual};

/// For a chat that takes longer the panel has signs of its own.
const PATIENCE: Duration = Duration::from_secs(3);
/// So long the ring waits to be told where the chat is to come.
const ADDRESS: Duration = Duration::from_millis(400);
/// The compositor has taken what was given to it a frame ago.
const FRAME: Duration = Duration::from_millis(17);

/// The ring is over the window.
static UP: AtomicBool = AtomicBool::new(false);
/// The chat is on its page and takes letters, or there is none to wait for.
static THERE: AtomicBool = AtomicBool::new(false);
/// The person is doing something: a menu may open below it.
static ENOUGH: AtomicBool = AtomicBool::new(false);

pub(crate) fn chat_is_there() {
    THERE.store(true, Ordering::Relaxed);
}

/// Whether the ring stands for the sign of the wait for this page.
pub(crate) fn stands_for(view: &str) -> bool {
    UP.load(Ordering::Relaxed) && (view.starts_with(CHAT_VIEW_ID) || view == "claudeBridge")
}

/// Hears a press anywhere in the window, and takes nothing of it.
pub(crate) fn listener() -> Option<impl IntoElement> {
    UP.load(Ordering::Relaxed).then(|| {
        gpui::canvas(
            |_, _, _| {},
            |_, (), window, _| {
                window.on_mouse_event(|_: &gpui::MouseDownEvent, phase, _, _| {
                    if phase == gpui::DispatchPhase::Capture {
                        ENOUGH.store(true, Ordering::Relaxed);
                    }
                });
            },
        )
        .absolute()
        .inset_0()
    })
}

/// Whether the ring goes now, and if so whether with the green answer.
fn goes(there: bool, disturbed: bool, waited: Duration) -> Option<bool> {
    (there || disturbed || waited >= PATIENCE).then_some(there)
}

pub(super) struct Cover {
    tree: Tree,
    device: IDCompositionDevice,
    under: IDCompositionVisual,
    window: (u32, u32),
    scale: f32,
    radius: f32,
    laid: Instant,
    shown: Instant,
    ready: Receiver<State>,
}

impl Cover {
    /// `None`: there was no ring, or the window is not the size it was made for.
    pub(super) fn lay(first: &gpui_windows::FirstFrame) -> Option<Self> {
        let kept = kept::take()?;
        let shown = kept.began?;
        let began = Instant::now();
        let to = first.composition()?;
        if to.size != kept.stand.window {
            return None;
        }
        let laid = (|| {
            let (device, size) = (&to.device, to.size);
            let since = shown.elapsed().as_secs_f64();
            let moves = super::moves();
            let mut tree = Tree::new(
                device,
                &to.d3d,
                size,
                &kept.behind,
                &kept.loads,
                since,
                moves,
            )?;
            tree.say(&kept.words, kept.sign.as_ref())?;
            // SAFETY: both visuals belong to the device of the window.
            unsafe { to.root.AddVisual(&tree.root, true, &to.content)? };
            tree.commit()?;
            windows::core::Result::Ok(tree)
        })();
        match laid {
            Ok(tree) => {
                crate::web::startup_log(format!("[start] ring laid in {:?}", began.elapsed()));
                Some(Self {
                    tree,
                    device: to.device,
                    under: to.root,
                    window: to.size,
                    scale: to.scale,
                    radius: kept.stand.radius(),
                    laid: Instant::now(),
                    shown,
                    ready: kept.ready,
                })
            }
            Err(error) => {
                crate::web::startup_log(format!("[start] no ring over the window: {error}"));
                None
            }
        }
    }

    pub(super) fn on_screen(&self) -> bool {
        self.laid.elapsed() >= FRAME
    }

    /// Opens the window, waits for the chat in its panel, and goes.
    pub(super) async fn go(
        mut self,
        first: gpui_windows::FirstFrame,
        root: Entity<RootView>,
        cx: &mut AsyncApp,
    ) {
        if !super::moves() {
            return;
        }
        let began = Instant::now();
        let executor = cx.background_executor().clone();
        let wait = |time| executor.timer(time);
        // A command can put something where the ring is.
        let _keys = cx.update(|cx| {
            cx.intercept_keystrokes(|event, _, cx| {
                if event.keystroke.modifiers.secondary(cx) || event.keystroke.key == "escape" {
                    ENOUGH.store(true, Ordering::Relaxed);
                }
            })
        });
        UP.store(true, Ordering::Relaxed);
        root.update(cx, |_, cx| cx.notify());
        let mut open = self.tree.open().is_ok();
        let (mut at, mut ring, mut line, mut green) = (None, None, None, false);
        let ready = loop {
            let waited = began.elapsed();
            if at.is_none() {
                // The list of the chats can come after the first picture.
                at = root.read_with(cx, |root, _| place(root));
                if let Some(to) = &at {
                    ring = spot(to.1, self.scale);
                    open &= ring.is_some_and(|(to, radius)| {
                        let size = (radius / self.radius).min(1.0);
                        self.tree.dock(to, size).is_ok()
                    });
                } else if waited >= ADDRESS {
                    open = false;
                }
            }
            self.below_the_notices(ring, &mut line);
            // Not before the window: the first picture of it is worth more.
            if !green && let Ok(state) = self.ready.try_recv() {
                let since = self.shown.elapsed().as_secs_f64();
                green = self.tree.prepare_ready(&state, since).is_ok();
                let _ = self.tree.commit();
            }
            if first.size() != Some(self.window) {
                break None;
            }
            let there = THERE.load(Ordering::Relaxed);
            let disturbed = !open
                || ENOUGH.load(Ordering::Relaxed)
                || at.as_ref().is_some_and(|(name, at)| moved(*at, name));
            if let Some(ready) = goes(there, disturbed, waited) {
                break Some(ready && green && at.is_some());
            }
            wait(Duration::from_millis(8)).await;
        };
        // Without the chat the panel shows its own sign again. With it the sign
        // would be seen through the ring until the page has its first picture.
        if ready != Some(true) {
            UP.store(false, Ordering::Relaxed);
            root.update(cx, |_, cx| cx.notify());
        }
        let docked = open && at.is_some();
        crate::web::startup_log(format!(
            "[start] ring leaves docked={docked} ready={ready:?} after {:?}",
            began.elapsed()
        ));
        if let Some(ready) = ready
            && let Ok(seconds) = self.tree.leave(ready)
        {
            let gone = Instant::now() + Duration::from_secs_f64(seconds) + FRAME;
            while Instant::now() < gone {
                self.below_the_notices(ring, &mut line);
                wait(Duration::from_millis(8)).await;
            }
        }
        if UP.swap(false, Ordering::Relaxed) {
            root.update(cx, |_, cx| cx.notify());
        }
    }

    fn below_the_notices(&self, ring: Option<((f32, f32), f32)>, line: &mut Option<f32>) {
        let now = ring.and_then(|ring| notices(ring, self.scale));
        if now != *line && self.tree.cut(now).is_ok() {
            *line = now;
        }
    }
}

impl Drop for Cover {
    fn drop(&mut self) {
        // SAFETY: the visual was added to this one. After a lost device both
        // calls fail, and the picture is gone with it.
        unsafe {
            let _ = self.under.RemoveVisual(&self.tree.root);
            let _ = self.device.Commit();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ring_holds_nobody_and_is_green_only_for_a_chat() {
        assert_eq!(goes(false, false, Duration::ZERO), None);
        assert_eq!(goes(true, false, Duration::ZERO), Some(true));
        assert_eq!(goes(false, true, Duration::ZERO), Some(false));
        assert_eq!(goes(false, false, PATIENCE), Some(false));
    }
}
