//! The ring over the window of the program. The window behind it is whole: it
//! draws, takes the keyboard and answers, and the chat comes up in it. Nothing
//! waits for the ring, it only goes when there is something to see.

use super::{
    kept,
    ring::{art::State, tree::Tree},
};
use crate::root::RootView;
use gpui::{AsyncApp, Entity, MouseButton, div, prelude::*, px};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};
use windows::Win32::Graphics::DirectComposition::{IDCompositionDevice, IDCompositionVisual};

/// A chat that takes longer comes up in an open window, as it does later on.
const PATIENCE: Duration = Duration::from_millis(2000);
/// The compositor has taken what was given to it a frame ago.
const FRAME: Duration = Duration::from_millis(17);

/// The ring hides the window.
static UP: AtomicBool = AtomicBool::new(false);
/// The chat is on its page and takes letters, or there is none to wait for.
static THERE: AtomicBool = AtomicBool::new(false);
/// The person has pressed something: no more of it.
static ENOUGH: AtomicBool = AtomicBool::new(false);

pub(crate) fn chat_is_there() {
    THERE.store(true, Ordering::Relaxed);
}

/// Below the strip at the top nothing can be pressed that is not seen.
pub(crate) fn shield() -> Option<impl IntoElement> {
    UP.load(Ordering::Relaxed).then(|| {
        div()
            .id("start-ring")
            .absolute()
            .top(px(kamin_metrics::TITLEBAR_HEIGHT))
            .left_0()
            .right_0()
            .bottom_0()
            .occlude()
            .on_mouse_down(MouseButton::Left, |_, _, cx| {
                ENOUGH.store(true, Ordering::Relaxed);
                cx.stop_propagation();
            })
    })
}

/// Whether the ring goes now, and if so whether with the green answer.
fn goes(there: bool, pressed: bool, waited: Duration) -> Option<bool> {
    (there || pressed || waited >= PATIENCE).then_some(there)
}

pub(super) struct Cover {
    tree: Tree,
    device: IDCompositionDevice,
    under: IDCompositionVisual,
    window: (u32, u32),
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
        let since = || shown.elapsed().as_secs_f64();
        let moves = super::moves();
        let laid = (|| {
            let mut tree = Tree::new(&to.device, &to.d3d, to.size, &kept.loads, since(), moves)?;
            tree.say(&kept.words, &kept.signs)?;
            // SAFETY: both visuals belong to the device of the window.
            unsafe { to.root.AddVisual(&tree.root, true, &to.content)? };
            tree.commit()?;
            windows::core::Result::Ok(tree)
        })();
        match laid {
            Ok(tree) => {
                UP.store(true, Ordering::Relaxed);
                crate::web::startup_log(format!("[start] ring laid in {:?}", began.elapsed()));
                Some(Self {
                    tree,
                    device: to.device,
                    under: to.root,
                    window: to.size,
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

    /// Until there is something to see, and then away.
    pub(super) async fn go(
        mut self,
        first: gpui_windows::FirstFrame,
        root: Entity<RootView>,
        cx: &mut AsyncApp,
    ) {
        let began = Instant::now();
        // The first picture of the window was made without the shield.
        root.update(cx, |_, cx| cx.notify());
        let executor = cx.background_executor().clone();
        let wait = |time| executor.timer(time);
        let mut green = false;
        let ready = loop {
            // Not before the window: the first picture of it is worth more.
            if !green && let Ok(state) = self.ready.try_recv() {
                let since = self.shown.elapsed().as_secs_f64();
                green = self.tree.prepare_ready(&state, since).is_ok();
                let _ = self.tree.commit();
            }
            if first.size() != Some(self.window) {
                // It was made for the window as it was.
                break None;
            }
            let there = THERE.load(Ordering::Relaxed);
            let pressed = ENOUGH.load(Ordering::Relaxed);
            if let Some(ready) = goes(there, pressed, began.elapsed()) {
                break Some(ready);
            }
            wait(Duration::from_millis(8)).await;
        };
        UP.store(false, Ordering::Relaxed);
        root.update(cx, |_, cx| cx.notify());
        crate::web::startup_log(format!(
            "[start] ring leaves ready={ready:?} after {:?}",
            began.elapsed()
        ));
        if let Some(ready) = ready
            && let Ok(seconds) = self.tree.leave(ready && green)
            && seconds > 0.0
        {
            wait(Duration::from_secs_f64(seconds) + FRAME).await;
        }
    }
}

impl Drop for Cover {
    fn drop(&mut self) {
        UP.store(false, Ordering::Relaxed);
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
