//! The start screen over the window of the program. That window is whole and can
//! be used at once: the picture only dissolves, and nothing waits for it.

use super::{kept, ring::tree::Tree};
use gpui::AsyncApp;
use std::time::{Duration, Instant};
use windows::Win32::Graphics::DirectComposition::{IDCompositionDevice, IDCompositionVisual};

/// The compositor has taken what was given to it a frame ago.
const FRAME: Duration = Duration::from_millis(17);

pub(super) struct Cover {
    tree: Tree,
    device: IDCompositionDevice,
    under: IDCompositionVisual,
    laid: Instant,
}

impl Cover {
    /// `None`: there was no picture, or the window is not the size it was made for.
    pub(super) fn lay(first: &gpui_windows::FirstFrame) -> Option<Self> {
        let kept = kept::take()?;
        let shown = kept.began?;
        let to = first.composition()?;
        if to.size != kept.stand.window {
            return None;
        }
        let laid = (|| {
            let mut tree = Tree::new(&to.device, &kept.d3d, to.size, &kept.behind, &kept.ring)?;
            if let Some(since) = super::lives(shown) {
                tree.live(since)?;
            }
            tree.say(&kept.words, kept.sign.as_ref())?;
            // SAFETY: both visuals belong to the device of the window.
            unsafe { to.root.AddVisual(&tree.root, true, &to.content)? };
            tree.commit()?;
            windows::core::Result::Ok(tree)
        })();
        match laid {
            Ok(tree) => Some(Self {
                tree,
                device: to.device,
                under: to.root,
                laid: Instant::now(),
            }),
            Err(error) => {
                crate::web::startup_log(format!("[start] no picture over the window: {error}"));
                None
            }
        }
    }

    pub(super) fn on_screen(&self) -> bool {
        self.laid.elapsed() >= FRAME
    }

    pub(super) async fn go(self, cx: &AsyncApp) {
        let wait = |time| cx.background_executor().timer(time);
        let device = self.device.clone();
        crate::web::startup_log("[start] picture leaves".into());
        if super::moves()
            && let Ok(lasts) = self.tree.leave()
        {
            wait(lasts + FRAME).await;
        }
        drop(self);
        // The compositor lets go of the pictures, and with them of the software
        // that made them, only at the commit after the one that took them away.
        wait(FRAME * 3).await;
        // SAFETY: a plain call. With a lost device there is nothing to let go.
        let _ = unsafe { device.Commit() };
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
