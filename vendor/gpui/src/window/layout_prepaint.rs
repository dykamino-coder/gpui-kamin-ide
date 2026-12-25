//! KaminIDE patch: isolated, uncropped layout and prepaint without a paint pass.

use super::*;

impl Window {
    pub(super) fn notify_final_layout(&self) {
        if let Some(observer) = &self.final_layout_observer { observer(self); }
    }

    /// Capture placement during prepaint; the reference keeps no live layout ID.
    pub fn solved_fragment(&self, id: LayoutId, origin: Point<Pixels>) -> Option<crate::SolvedFragment> {
        let session = self.solved.borrow();
        let session = session.as_ref().filter(|s| !s.serving())?;
        let tree = self.layout_engine.as_ref()?.layout_tree_id().raw();
        let (node, pass) = session.recorded_key(tree, id)?;
        Some(crate::SolvedFragment {
            node, pass, origin: [origin.x.into(), origin.y.into()], scale: self.scale_factor(),
        })
    }

    /// Run a document's complete layout/prepaint in a temporary element arena.
    /// The caller may retain immutable outputs, never elements or layout IDs.
    /// Frame scratch, element states and the previous solved mode are restored,
    /// including when the caller unwinds. No paint or presentation is requested.
    pub fn with_layout_prepaint<R>(
        &mut self,
        place: &ElementPlace,
        recording: Option<crate::SolvedLayout>,
        cx: &mut App,
        f: impl FnOnce(&mut Window, &mut App) -> R,
    ) -> R {
        self.with_layout_prepaint_finalized(place, recording, cx, None, f, |result, _, _| result)
    }

    /// KaminIDE patch: seal observed outputs after deferred work, before destroying the tree.
    pub fn with_layout_prepaint_finalized<R, S>(
        &mut self,
        place: &ElementPlace,
        recording: Option<crate::SolvedLayout>,
        cx: &mut App,
        observer: Option<Rc<dyn Fn(&Window)>>,
        f: impl FnOnce(&mut Window, &mut App) -> R,
        finish: impl FnOnce(R, &mut Window, &mut App) -> S,
    ) -> S {
        assert!(self.invalidator.not_drawing() && !self.read_states.active);
        let scratch = Frame::new(DispatchTree::new(cx.keymap.clone(), cx.actions.clone()));
        let frame = mem::replace(&mut self.next_frame, scratch);
        let states = mem::take(&mut self.read_states);
        let solved = self.solved.replace(recording.map(|record| {
            crate::solved::Session::new(crate::SolvedMode::Record(record))
        }));
        self.layout_prepaint_active = true;
        self.with_restore(
            (frame, states, solved),
            |window, (frame, states, solved)| {
                mem::swap(&mut window.next_frame, frame);
                mem::swap(&mut window.read_states, states);
                window.solved.replace(solved.take());
                window.layout_prepaint_active = false;
                window.invalidator.set_phase(DrawPhase::None);
            },
            |window| {
                let names = window.solved_begin_draw();
                window.with_layout_read(place, cx, |window, cx| {
                    let previous = mem::replace(&mut window.final_layout_observer, observer);
                    let result = window.with_restore(previous, |window, previous| {
                        window.final_layout_observer = previous.take();
                    }, |window| {
                        let result = f(window, cx);
                        window.prepaint_deferred_range(0, false, cx);
                        result
                    }).0;
                    window.solved_end_draw(names);
                    finish(result, window, cx)
                })
            },
        ).0
    }

    pub(super) fn layout_prepaint_mask(&self) -> Option<ContentMask<Pixels>> {
        self.layout_prepaint_active.then(|| ContentMask {
            bounds: Bounds {
                origin: point(px(-1.0e20), px(-1.0e20)),
                size: size(px(2.0e20), px(2.0e20)),
            },
        })
    }

    /// Obtain the current content mask during element drawing.
    pub fn content_mask(&self) -> ContentMask<Pixels> {
        self.invalidator.debug_assert_paint_or_prepaint();
        if let Some(mask) = self.layout_prepaint_mask() { return mask; }
        if let Some(mask) = self.segment_capture_mask() { return mask; }
        self.content_mask_stack.last().cloned().unwrap_or(ContentMask {
            bounds: Bounds { origin: Point::default(), size: self.viewport_size },
        })
    }
}
