//! Explicit document layout, independent of the production scrolling/painting path.

use super::Document;
use crate::RenderOpts;
use gpui::{
    AnyElement, App, AvailableSpace, ElementPlace, IntoElement, ParentElement, SolvedLayout,
    Styled, Window, div, point, px, rgb, size,
};
use kamin_layout::layout::retained::{
    capture::LayoutCapture,
    pass::{LayoutInputs, LayoutPass},
};
use std::rc::Rc;

impl Document {
    /// Ensure a complete accepted pass for the current owner epochs and layout inputs.
    /// Resource changes or incomplete leaf outputs leave the previous publication intact.
    /// This synchronous operation schedules no frame and performs no painting.
    pub fn ensure_layout_pass(
        &self,
        opts: &RenderOpts,
        place: &ElementPlace,
        window: &mut Window,
        cx: &mut App,
    ) -> Option<Rc<LayoutPass>> {
        self.layout_pass_timed(opts, place, window, cx, &mut Default::default())
            .ok()
    }

    pub(in crate::document) fn layout_pass_timed(
        &self,
        opts: &RenderOpts,
        place: &ElementPlace,
        window: &mut Window,
        cx: &mut App,
        phases: &mut [std::time::Duration; 4],
    ) -> Result<Rc<LayoutPass>, &'static str> {
        use std::time::Instant;
        self.state.values.set_doc_family(&opts.text.font_family);
        crate::values::image_values::refresh(self.state.frame_values());
        let resources = self.state.values.resources_unchanged();
        let inputs = self.layout_inputs(opts, window);
        if resources && let Some(pass) = self.state.boxes.borrow().layout_pass(&inputs) {
            return Ok(pass);
        }
        if refuses_sideways_lr(&self.nodes) {
            crate::work::add!(DocumentLayoutRefusedSideways, 1);
            crate::why::note("document_layout.refused_sideways_lr", || {
                "counterclockwise paragraph output is not replayable; use the ordinary frame path"
                    .into()
            });
            return Err("sideways-lr requires the ordinary frame path");
        }
        // Some adapters refine intrinsic facts during prepaint. Settle them here,
        // without exposing an intermediate publication or requiring a painted frame.
        for _ in 0..8 {
            let inputs = self.layout_inputs(opts, window);
            let owners: Vec<kamin_layout::document::boxes::LayoutOwnerKey> =
                self.state.boxes.borrow().layout_root_keys();
            let candidate = SolvedLayout::document();
            let capture = LayoutCapture::default();
            let mut opts = opts.clone();
            opts.frag.layout_capture = Some(capture.clone());
            window.with_layout_prepaint(place, Some(candidate.clone()), cx, |window, cx| {
                let t = Instant::now();
                let mut root = self.layout_root(&opts);
                phases[0] += t.elapsed();
                let t = Instant::now();
                root.request_layout(window, cx);
                phases[1] += t.elapsed();
                let t = Instant::now();
                root.layout_as_root(
                    size(
                        AvailableSpace::Definite(px(opts.viewport.0)),
                        AvailableSpace::Definite(px(opts.viewport.1)),
                    ),
                    window,
                    cx,
                );
                phases[2] += t.elapsed();
                let t = Instant::now();
                root.prepaint_at(point(px(0.), px(0.)), window, cx);
                phases[3] += t.elapsed();
            });
            if inputs != self.layout_inputs(&opts, window)
                || owners != self.state.boxes.borrow().layout_root_keys()
                || !self.state.values.layout_ready()
            {
                continue;
            }
            if !self.state.values.resources_unchanged() {
                return Err("resources changed during the document pass");
            }
            return self
                .state
                .boxes
                .borrow_mut()
                .publish_layout_pass(
                    owners,
                    inputs,
                    candidate
                        .accept()
                        .ok_or("FlowNode state differs from its canonical output")?,
                    capture.take(),
                )
                .ok_or("document owners or captured fragment geometry changed during publication");
        }
        Err("document layout did not converge within eight uncropped passes")
    }

    /// Read the last fully accepted fragment rectangles without entering a frame.
    /// A subsequent explicit ensure replaces all rectangles atomically after invalidation.
    pub fn node_geometry(&self, node: u64) -> Vec<gpui::Bounds<gpui::Pixels>> {
        self.state.boxes.borrow().node_geometry(node)
    }

    pub(in crate::document) fn layout_root(&self, opts: &RenderOpts) -> AnyElement {
        let _identity = gpui::enter_layout_fragment(0, 0);
        let (w, h) = opts.viewport;
        div()
            .w(px(w))
            .h(px(h))
            .bg(rgb(0xffffff))
            .text_size(opts.text.font_size)
            .font_family(opts.text.font_family.clone())
            .children(self.render(opts))
            .into_any_element()
    }

    fn layout_inputs(&self, opts: &RenderOpts, window: &Window) -> LayoutInputs {
        LayoutInputs {
            viewport: opts.viewport,
            text: opts.text.clone(),
            normal_line_height: opts.normal_line_height,
            scale: window.scale_factor(),
            fonts: self.state.values.font_snapshot().generation,
            images: self.state.values.images.borrow().snapshot().revision(),
        }
    }
}

fn refuses_sideways_lr(nodes: &[crate::dom::Node]) -> bool {
    use crate::style::computed::writing_mode::Turn;
    let mut pending: Vec<_> = nodes.iter().collect();
    while let Some(node) = pending.pop() {
        if let crate::dom::Node::Element(element) = node {
            if element.style.cascaded().wm().line_turn() == Turn::CounterClockwise {
                return true;
            }
            pending.extend(element.children.iter());
        }
    }
    false
}

#[cfg(test)]
mod tests;
