//! Restyle retained painters against the geometry the replay will show.

use super::super::record::{FrameMiss, Record, Replay};
use super::super::window_key::WindowKey;
use super::Retained;
use gpui::{App, Window};

impl Retained {
    pub(super) fn plan_replay(
        &self,
        record: &Record,
        key: &WindowKey,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<Replay, FrameMiss> {
        let check = |window: &Window, moved| {
            record.replay(
                &self.slot,
                self.key.as_ref(),
                key,
                window,
                &self.builder.store,
                moved,
                &window.hover_view(cx),
            )
        };
        let mut initial = check(window, false)?;
        if let (Some(preparation), Replay::Scrolled(plan)) = (&self.preparation, &mut initial) {
            preparation.queue.protect(window, plan);
        }
        let mut repaint = |window: &mut Window| {
            let moved = self
                .builder
                .repaint_boxes(window, cx)
                .ok_or_else(|| FrameMiss::Boxes.noted())?;
            if let Some(layer) = self.builder.store.scene_layer() {
                window.refresh_layer_children(&layer);
            }
            record.replay(
                &self.slot,
                self.key.as_ref(),
                key,
                window,
                &self.builder.store,
                moved,
                &window.hover_view(cx),
            )
        };
        match initial {
            Replay::Scrolled(plan) => window.with_scroll_replay_hover(&plan, repaint),
            Replay::Still => repaint(window),
        }
    }
}
