//! Explicit document layout, independent of the production scrolling/painting path.

use super::Document;
use crate::RenderOpts;
use gpui::{
    AnyElement, App, AvailableSpace, ElementPlace, IntoElement, ParentElement, SolvedLayout,
    Styled, Window, div, point, px, rgb, size,
};
use kamin_layout::layout::retained::{
    capture::{Candidate, LayoutCapture},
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
    ) -> Result<Rc<LayoutPass>, String> {
        self.layout_pass_checked(opts, place, window, cx, phases, |_, _, _, _| {})
    }

    fn layout_pass_checked(
        &self,
        opts: &RenderOpts,
        place: &ElementPlace,
        window: &mut Window,
        cx: &mut App,
        phases: &mut [std::time::Duration; 4],
        before_seal: impl Fn(&LayoutCapture, gpui::LayoutId, &mut Window, &mut App),
    ) -> Result<Rc<LayoutPass>, String> {
        use std::time::Instant;
        self.state.values.set_doc_family(&opts.text.font_family);
        let inputs = self.layout_inputs(opts, window);
        if let Some(pass) = self.state.boxes.borrow().layout_pass(&inputs) {
            return Ok(pass);
        }
        crate::values::image_values::refresh(self.state.frame_values());
        self.state.values.resources_unchanged();
        // Some adapters refine intrinsic facts during prepaint. Settle them here,
        // without exposing an intermediate publication or requiring a painted frame.
        let capture = LayoutCapture::default();
        for _ in 0..8 {
            capture.clear();
            let inputs = self.layout_inputs(opts, window);
            let owners: Vec<kamin_layout::document::boxes::LayoutOwnerKey> =
                self.state.boxes.borrow().layout_root_keys();
            let candidate = SolvedLayout::physical_outputs();
            let required = self.state.boxes.borrow().layout_manifest(&self.nodes);
            let mut opts = opts.clone();
            opts.frag.layout_capture = Some(capture.clone());
            window.with_layout_prepaint_finalized(
                place,
                Some(candidate.clone()),
                cx,
                Some(capture.observer()),
                |window, cx| {
                    let t = Instant::now();
                    let mut root = self.layout_root(&opts);
                    phases[0] += t.elapsed();
                    let t = Instant::now();
                    let id = root.request_layout(window, cx);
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
                    id
                },
                |id, window, cx| {
                    before_seal(&capture, id, window, cx);
                    capture.seal(window)
                },
            )?;
            capture.report();
            if inputs != self.layout_inputs(&opts, window)
                || owners != self.state.boxes.borrow().layout_root_keys()
                || !self.state.values.layout_ready()
            {
                continue;
            }
            if !self.state.values.resources_unchanged() {
                return Err("resources changed during the document pass".into());
            }
            let publication_started = Instant::now();
            let physical: Candidate = capture.finish(
                &self.state.boxes.borrow(),
                candidate
                    .accept()
                    .ok_or("FlowNode state differs from its canonical output")?,
                required,
                &self.nodes,
            )?;
            kamin_style::journal::note("layout-physical-publication", || {
                format!(
                    "collect_and_detach_ms={:.3}",
                    publication_started.elapsed().as_secs_f64() * 1000.
                )
            });
            if let Some(reason) = self
                .state
                .boxes
                .borrow()
                .layout_publication_error(&physical, &self.nodes)
            {
                return Err(reason);
            }
            return kamin_layout::document::boxes::BoxTree::edit(&self.state.boxes)
                .publish_layout_pass(owners, inputs, physical)
                .ok_or_else(|| {
                    "document owners or captured fragment geometry changed during publication"
                        .into()
                });
        }
        Err("document layout did not converge within eight uncropped passes".into())
    }

    /// Internal synchronous read. Freshness failure is distinct from an absent CSS box.
    pub fn current_node_geometry(
        &self,
        node: u64,
        opts: &RenderOpts,
        place: &ElementPlace,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<Vec<gpui::Bounds<gpui::Pixels>>, String> {
        self.layout_pass_timed(opts, place, window, cx, &mut Default::default())?;
        Ok(self.state.boxes.borrow().node_geometry(node))
    }

    // Tests may inspect an old publication while a replacement is being prepared.
    #[cfg(test)]
    pub(in crate::document) fn node_geometry(&self, node: u64) -> Vec<gpui::Bounds<gpui::Pixels>> {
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
        let mut text: gpui::TextStyle = opts.text.clone();
        text.color = gpui::TextStyle::default().color;
        text.background_color = None;
        text.underline = None;
        text.strikethrough = None;
        LayoutInputs {
            viewport: opts.viewport,
            text,
            normal_line_height: opts.normal_line_height,
            scale: window.scale_factor(),
            fonts: self.state.values.font_snapshot().generation,
            images: self.state.values.images.borrow().snapshot().revision(),
            resources: self.state.values.resource_revision(),
        }
    }
}

#[cfg(test)]
mod tests;
