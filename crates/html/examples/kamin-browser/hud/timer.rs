//! One owner reconciles the sampler with panel and recorder state.

use crate::app::Browser;
use gpui::{Context, Task, Window};
use std::time::{Duration, Instant};

impl Browser {
    pub fn sync_hud_timer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // Dropping even a completed task removes stale ownership before restart.
        self.hud_task = None;
        if self.hud.visible || self.hud.recording() {
            self.hud_task = Some(start(window, cx));
        }
    }
}

pub fn start(window: &mut Window, cx: &mut Context<Browser>) -> Task<()> {
    cx.spawn_in(window, async move |this, cx| {
        loop {
            cx.background_executor().timer(Duration::from_secs(1)).await;
            let alive = this.update_in(cx, |this, window, cx| {
                if !this.hud.visible && !this.hud.recording() {
                    return None;
                }
                this.hud.sample(this.viewport, window);
                Some(if this.hud.visible {
                    let at = Instant::now();
                    cx.notify();
                    Some(at)
                } else {
                    None
                })
            });
            let Ok(Some(_notified)) = alive else { break };
            #[cfg(feature = "why-profiler")]
            if let Some(at) = _notified {
                let _ = this.update(cx, |this, _| this.hud.panel_notified(at));
            }
        }
    })
}
