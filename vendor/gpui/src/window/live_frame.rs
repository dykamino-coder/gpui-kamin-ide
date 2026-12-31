//! KaminIDE patch: a frame in which only live parts of the drawn one moved.
//!
//! The place of a moving quad (`paint_moving_quad`) and the composite of a live
//! group (`paint_live_group`) are values of the scene, read after recording. When
//! nothing else changed there is nothing to record: the values are read again
//! into the scene on the screen and the renderer redraws where they differ, as a
//! compositor of a browser runs an animation without its document.

use super::{App, Window, host_quad, live_group};

impl crate::Scene {
    /// KaminIDE patch: opaque local marker of the painted scene, or zero.
    #[doc(hidden)]
    pub fn presentation_marker(&self) -> u64 {
        self.book.presentation_marker
    }
}

impl Window {
    /// Mark this scene while painting. The marker survives live composition
    /// and retries, but is cleared on reuse. It never schedules a frame.
    #[doc(hidden)]
    pub fn mark_presentation(&mut self, marker: u64) {
        self.next_frame.scene.book.presentation_marker = marker;
    }

    /// Ask for a frame that reads again what the live parts of this one show.
    /// Nothing is rendered, laid out or painted for it, unless something else
    /// asks for that too. Called from a next-frame callback it is that frame.
    pub fn refresh_live(&mut self) {
        self.live_changed = true;
        self.platform_window.schedule_frame();
        self.invalidator.wake_platform();
    }

    /// Whether only live parts changed since the last frame (`refresh_live`).
    pub(crate) fn wants_live_frame(&self) -> bool {
        self.live_changed
    }

    /// Bring the drawn frame to this moment. `false`: it has to be drawn anew.
    pub(crate) fn step_live_frame(&mut self, cx: &App) -> bool {
        self.live_changed = false;
        let Some(before) = self.rendered_frame.scene.live_marks() else {
            self.refresh_host_properties();
            return false;
        };
        let scene = &mut self.rendered_frame.scene;
        let goes_on = host_quad::sample(scene, self.scale_factor, cx) | live_group::sample(scene, cx);
        if scene.note_live_frame(before, self.scene_serial + 1) {
            self.scene_serial += 1;
            self.needs_present.set(true);
            self.present();
        }
        if goes_on {
            self.on_next_frame(|window, _| window.refresh_host_properties());
        }
        crate::frame_perf::LIVE_FRAMES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        true
    }
}

#[cfg(test)]
#[path = "live_frame_tests.rs"]
mod tests;
