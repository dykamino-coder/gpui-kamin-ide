//! The frame build an element runs itself when no replay fits (`Retained`).

use crate::document::state::DocState;
use crate::dom::Node;
use crate::layout::reuse::FlowReuse;
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div, px, rgb};
use std::cell::Cell;
use std::rc::Rc;

/// The frame build the element runs itself when the replay did not fit.
pub(super) struct Builder {
    pub(super) state: Rc<DocState>,
    /// Captured after synchronous resource resolution, before layout observers.
    pub(super) generation: Cell<crate::values::readiness::LayoutGeneration>,
    pub(super) nodes: Rc<Vec<Node>>,
    /// The number of tree `nodes` (`Document::tree`).
    pub(super) tree: u64,
    pub(super) opts: crate::RenderOpts,
    pub(super) store: Rc<crate::layout::reuse::Store>,
    /// The build counters before the frame's first build: a second build (after
    /// a stand-in refusal) starts from them, as the first did.
    pub(super) counters: Cell<Option<crate::layout::reuse::Counters>>,
    /// No resource changed since the previous frame: the window's frame tree
    /// may keep measured leaves by their layout keys (gpui::Window::with_layout_keys).
    pub(super) layout_keys: Cell<bool>,
    pub(super) phases: crate::why::root::Attempt,
    pub(super) work: crate::why::root::Journal,
    /// DevTools `why`: the host input whose change from the recorded frame
    /// lays this frame out again (`FrameKey::changed`).
    pub(super) relaid: Option<(&'static str, String)>,
}

impl super::FrameKey {
    pub(super) fn of(opts: &crate::RenderOpts, state: &DocState) -> Option<Self> {
        opts.cx.contracts.document_root.is_none().then(|| Self {
            generation: state.values.layout_generation(),
            viewport: opts.viewport,
            text: opts.text.clone(),
            normal_line_height: opts.normal_line_height,
            freeze_scrollbars: opts.cx.deferred.freeze_scrollbars,
        })
    }

    /// The host input that differs from `old`, and what changed.
    pub(super) fn changed(&self, old: &Self) -> Option<(&'static str, String)> {
        let (a, b) = (old.viewport, self.viewport);
        let what = if a != b {
            return Some((
                "viewport",
                format!("viewport {}x{} -> {}x{}", a.0, a.1, b.0, b.1),
            ));
        } else if self.text != old.text {
            "text_style"
        } else if self.normal_line_height != old.normal_line_height {
            "line_height"
        } else if self.freeze_scrollbars != old.freeze_scrollbars {
            "scrollbars"
        } else if self.generation.fonts != old.generation.fonts {
            "fonts"
        } else if self.generation.images != old.generation.images {
            "images"
        } else if self.generation.embedded != old.generation.embedded {
            "embedded"
        } else if self.generation != old.generation {
            "environment"
        } else {
            return None;
        };
        Some((what, what.to_owned()))
    }
}

impl Builder {
    /// The viewport box with the document tree: an initial containing block of
    /// exact size, the UA white canvas and the window text of the host options.
    /// Root-flow blocks are recorded for the next frames and, with `allow`,
    /// fitting ones are replaced by their earlier records (`layout::reuse`).
    /// `drawn`: a build inside prepaint, the frame already begun (`Store::draw`).
    /// `hover`: the hover the window shows, which replays check
    /// (`layout::reuse::ReplayRecord::hovers_hold`).
    pub(super) fn build(
        &self,
        allow: bool,
        drawn: bool,
        hover: gpui::HoverView,
    ) -> (AnyElement, Option<Rc<FlowReuse>>) {
        let _phase = self.phases.enter(crate::why::root::Phase::Build);
        let (w, h) = self.opts.viewport;
        let again = self.counters.get().is_some();
        // The frame's first build lays the whole tree out under the new input.
        if let Some(&(source, ref detail)) = self.relaid.as_ref().filter(|_| !again) {
            let _source = kamin_style::journal::source(source);
            let n = crate::document::count_nodes(&self.nodes) as u64;
            kamin_style::journal::rebuild(
                kamin_style::journal::Work::Layout,
                0,
                n,
                "host_input",
                || format!("{detail}: the document's {n} nodes are laid out under it"),
            );
        }
        match self.counters.get() {
            Some(counters) => counters.write(&self.opts.cx),
            None => self
                .counters
                .set(Some(crate::layout::reuse::Counters::read(&self.opts.cx))),
        }
        // As in render_tree, bind the host family before comparing inputs.
        // A rebuilt DOM starts with an empty family even for the same host.
        self.state
            .values
            .set_doc_family(&self.opts.text.font_family);
        // The frame's loader poll can discover another change after the
        // replay check. Resolve it before any retained layout is consulted.
        let mut opts =
            super::super::scope::frame_opts(&self.state, (&self.nodes, self.tree), &self.opts);
        let before = self.state.values.layout_generation();
        if !self.store.begin_layout(before) {
            self.layout_keys.set(false);
        }
        let flow = FlowReuse::new(self.store.clone(), &self.nodes, allow, drawn, again, hover);
        opts.cx.contracts.reuse = flow.clone();
        let tree = div()
            .w(px(w))
            .h(px(h))
            .bg(rgb(0xffffff))
            .text_size(self.opts.text.font_size)
            .font_family(self.opts.text.font_family.clone())
            .children(super::super::scope::render_frame(
                &self.state,
                &self.nodes,
                &opts,
            ))
            .into_any_element();
        self.state.values.track_child_inputs();
        let generation = self.state.values.layout_generation();
        if generation != before {
            self.layout_keys.set(false);
        }
        self.generation.set(generation);
        (tree, flow)
    }
}
