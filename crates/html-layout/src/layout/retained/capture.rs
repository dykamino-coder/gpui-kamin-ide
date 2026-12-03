//! Collect physical output from completed layout trees, independently of prepaint visits.

use crate::dom::BoxId;
use crate::hooks::{Hooks, IntoHooked};
use crate::layout::fragment::geometry::Node;
use gpui::{AnyElement, App, Bounds, LayoutId, Pixels, Window};
use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    rc::Rc,
};
mod cuts;
mod flow;
mod output;
mod trace;
pub use flow::flow_identity;
pub use output::Candidate;
pub use trace::inline_route;
pub(crate) use trace::inline_span;

#[derive(Clone, Debug, Default)]
pub struct LayoutCapture(Rc<RefCell<Captured>>);

#[derive(Debug, Default)]
struct Captured {
    trace: trace::Trace,
    paths: HashMap<(BoxId, u32), Rc<Vec<u64>>>,
    nodes: HashMap<(BoxId, u32), Probe>,
    trees: HashMap<gpui::LayoutTreeId, HashSet<(BoxId, u32)>>,
    cuts: HashMap<Vec<u64>, cuts::Cut>,
}

#[derive(Debug)]
struct Probe {
    node: Node,
    bounds: Option<Bounds<Pixels>>,
    version: Option<gpui::LayoutSpace>,
}

impl LayoutCapture {
    /// Reuse temporary storage when input refinement requires a fresh candidate.
    pub fn clear(&self) {
        kamin_style::journal::clear_layout_outputs();
        let mut captured = self.0.borrow_mut();
        captured.paths.clear();
        captured.nodes.clear();
        captured.trees.clear();
        captured.cuts.clear();
        captured.trace.clear();
    }

    /// Runs after layout calculation/placement, including trees owned by nested adapters.
    pub fn observer(&self) -> Rc<dyn Fn(&Window)> {
        let capture: LayoutCapture = self.clone();
        Rc::new(move |window| {
            let mut captured: std::cell::RefMut<'_, Captured> = capture.0.borrow_mut();
            let Captured { trees, nodes, .. } = &mut *captured;
            let nodes: &mut HashMap<(BoxId, u32), Probe> = nodes;
            let Some(keys) = trees.get(&window.layout_tree_id()) else {
                return;
            };
            for key in keys {
                let Some(probe) = nodes.get_mut(key) else {
                    continue;
                };
                if probe.node.id_in(window).is_some() {
                    probe.bounds = probe.node.read(window).map(|layout| {
                        probe.version = Some(layout.space);
                        Bounds::new(
                            layout.normal.origin + layout.relative_offset,
                            layout.normal.size,
                        )
                    });
                }
            }
        })
    }

    fn register(&self, owner: BoxId, number: u32, id: LayoutId, window: &Window) {
        let mut captured = self.0.borrow_mut();
        captured
            .trees
            .entry(window.layout_tree_id())
            .or_default()
            .insert((owner, number));
        captured.nodes.insert(
            (owner, number),
            Probe {
                node: Node::capture(id, window),
                bounds: None,
                version: None,
            },
        );
    }

    /// Seal the still-live producer tree before accepting any of its physical parts.
    pub fn seal(&self, window: &Window) -> Result<(), String> {
        for probe in self.0.borrow().nodes.values() {
            if probe.node.id_in(window).is_none() {
                continue;
            }
            let layout = probe
                .node
                .read(window)
                .ok_or("final layout output was invalidated")?;
            if probe.version != Some(layout.space)
                || probe.bounds
                    != Some(Bounds::new(
                        layout.normal.origin + layout.relative_offset,
                        layout.normal.size,
                    ))
            {
                return Err("physical layout changed after its final calculation".into());
            }
        }
        Ok(())
    }
}

pub fn build(
    opts: &crate::layout::options::RenderOpts,
    node: u64,
    f: impl FnOnce() -> AnyElement,
) -> AnyElement {
    if !gpui::document_layout_naming() {
        return f();
    }
    let (_identity, owner, number) = identity(opts, node);
    wrap(f(), owner, number, opts.frag.layout_capture.clone())
}

pub fn identity(
    opts: &crate::layout::options::RenderOpts,
    node: u64,
) -> (gpui::LayoutIdentity, Option<BoxId>, u32) {
    let owner = gpui::document_layout_naming()
        .then(|| opts.cx.doc().boxes.borrow().box_of(node))
        .flatten();
    identity_with_owner(opts, node, owner)
}

#[track_caller]
pub fn element_identity(
    opts: &crate::layout::options::RenderOpts,
    element: &crate::dom::Element,
) -> (gpui::LayoutIdentity, Option<BoxId>, u32) {
    let owner = gpui::document_layout_naming()
        .then(|| opts.cx.doc().boxes.borrow().element_box(element))
        .flatten();
    if let (Some(owner), Some(capture)) = (owner, &opts.frag.layout_capture) {
        let capture: &LayoutCapture = capture;
        capture
            .0
            .borrow_mut()
            .trace
            .named(owner, std::panic::Location::caller());
    }
    identity_with_owner(opts, element.node_id, owner)
}

fn identity_with_owner(
    opts: &crate::layout::options::RenderOpts,
    node: u64,
    owner: Option<BoxId>,
) -> (gpui::LayoutIdentity, Option<BoxId>, u32) {
    let (identity, number) = if let Some(owner) = owner {
        let key = (u64::from(owner.generation) << 32) | u64::from(owner.slot);
        let identity = gpui::enter_layout_fragment_path(key, &opts.frag.fragment_path);
        if let Some(capture) = &opts.frag.layout_capture {
            let capture: &LayoutCapture = capture;
            capture
                .0
                .borrow_mut()
                .paths
                .insert((owner, identity.1), opts.frag.fragment_path.clone());
        }
        identity
    } else {
        (gpui::enter_layout_identity(node), 0)
    };
    (identity, owner, number)
}

pub fn wrap(
    inner: AnyElement,
    owner: Option<BoxId>,
    number: u32,
    capture: Option<LayoutCapture>,
) -> AnyElement {
    if !gpui::document_layout_naming() {
        return inner;
    }
    if let (Some(owner), Some(capture)) = (owner, &capture) {
        let capture: &LayoutCapture = capture;
        capture.0.borrow_mut().trace.wrapped(owner);
    }
    Marker {
        inner,
        owner,
        number,
        capture,
    }
    .hooked()
}

struct Marker {
    inner: AnyElement,
    owner: Option<BoxId>,
    number: u32,
    capture: Option<LayoutCapture>,
}

impl Hooks for Marker {
    fn paint_boundary(&self) -> bool {
        false
    }
    fn dispatch_node(&self) -> bool {
        false
    }
    type Layout = LayoutId;
    type Prepaint = ();

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, LayoutId) {
        if let (Some(owner), Some(capture)) = (self.owner, &self.capture) {
            let capture: &LayoutCapture = capture;
            capture.0.borrow_mut().trace.requested(owner);
        }
        let id = self.inner.request_layout(window, cx);
        if !gpui::solved_layout_measure()
            && let (Some(owner), Some(capture)) = (self.owner, &self.capture)
        {
            capture.register(owner, self.number, id, window);
        }
        (id, id)
    }

    fn prepaint(&mut self, _: Bounds<Pixels>, _: &mut LayoutId, window: &mut Window, cx: &mut App) {
        self.inner.prepaint(window, cx);
    }

    fn paint(
        &mut self,
        _: Bounds<Pixels>,
        _: &mut LayoutId,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        crate::hooks::paint_reopen(window, |window| self.inner.paint(window, cx));
    }
}
