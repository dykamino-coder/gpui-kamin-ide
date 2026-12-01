//! Resolve a root layout once its constraints and the previous frame are known.

use super::super::window_key::WindowKey;
use super::{Builder, UpdatePhase};
use crate::layout::reuse::FlowReuse;
use gpui::{AnyElement, App, AvailableSpace, Bounds, Pixels, Window, size};
use std::rc::Rc;

/// The actual element may be drawn under another clip or in another frame
/// than the rendering step. Its detached layout is final only in this context.
pub(in crate::document::retained) struct CheckedRoot {
    epoch: u64,
    window: WindowKey,
    stale: bool,
}

impl CheckedRoot {
    pub(super) fn new(epoch: u64, environment: WindowKey, window: &Window) -> Self {
        Self {
            epoch,
            window: environment,
            stale: window.layout_stale(),
        }
    }

    pub(in crate::document::retained) fn holds(
        &self,
        epoch: u64,
        environment: Option<&WindowKey>,
        window: &Window,
    ) -> bool {
        self.epoch == epoch
            && self.stale == window.layout_stale()
            && window.retained_root_environment()
            && Some(&self.window) == environment
    }
}

impl Builder {
    pub(in crate::document::retained) fn layout_checked(
        &self,
        bounds: Bounds<Pixels>,
        window: &mut Window,
        cx: &mut App,
        mut observe: impl FnMut(UpdatePhase),
    ) -> (
        AnyElement,
        Option<Rc<FlowReuse>>,
        gpui::RetainedLayoutInputs,
        Option<gpui::RetainedSubtree>,
    ) {
        let space = size(
            AvailableSpace::Definite(bounds.size.width),
            AvailableSpace::Definite(bounds.size.height),
        );
        let mut allow = bounds.origin == Default::default() && window.retained_root_environment();
        loop {
            let retry = self.counters.get().is_some();
            let (mut tree, flow) = self.build(allow, true, window.hover_view(cx));
            observe(UpdatePhase::Built);
            let (root, inputs) = window.record_layout_inputs(|window| {
                window.with_layout_keys(self.layout_keys && !retry, |window| {
                    let start = window.layout_request_position();
                    let root = {
                        let _phase = self.phases.enter(crate::why::root::Phase::RequestLayout);
                        tree.request_layout(window, cx)
                    };
                    observe(UpdatePhase::Requested);
                    let _phase = self.phases.enter(crate::why::root::Phase::Layout);
                    tree.layout_as_root(space, window, cx);
                    (start, root)
                })
            });
            let refused = flow
                .as_ref()
                .filter(|flow| !self.validate_flow(flow, window));
            observe(UpdatePhase::LaidOut);
            if let Some(flow) = refused
                && allow
            {
                flow.note_rebuild();
                // First rebuild the refused blocks. If that layout also fails,
                // build the full tree. Other blocks keep their reuse on the first retry.
                allow = !retry;
                continue;
            }
            // The frames that replay this layout keep its nodes (`LayoutCarry`).
            let layout = window.capture_layout(root.0, root.1);
            return (tree, flow, inputs, layout);
        }
    }

    /// `FlowReuse::validate` where this frame's prepaint puts the blocks: a
    /// flow under the root scroller moves by the scroll translation its frame
    /// paints (`gpui::ScrollHandle::painted_offset`), as Blink maps the cull
    /// rect through the scroll translation (`CullRect::ApplyScrollTranslation`).
    pub(in crate::document::retained) fn validate_flow(
        &self,
        flow: &FlowReuse,
        window: &mut Window,
    ) -> bool {
        match &self.state.root_scroll {
            // What the frame records past the screen, as its prepaint does
            // (`Retained::prepaint_record`): a scrolled replay shows it.
            Some(root) => {
                let shift = root.handle.painted_offset(window.scale_factor());
                let margin = self.state.scrolling.margin();
                window.with_scroll_interest_margin(margin, |window| {
                    window.with_exact_element_offset(shift, |window| flow.validate(window))
                })
            }
            None => flow.validate(window),
        }
    }
}
