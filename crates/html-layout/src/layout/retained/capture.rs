//! Prepaint publishes references to canonical geometry, without painting or retaining elements.

use super::pass::BoxFragment;
use crate::{
    dom::BoxId,
    hooks::{Hooks, IntoHooked},
};
use gpui::{AnyElement, App, Bounds, LayoutId, Pixels, Window};
use std::{cell::RefCell, collections::HashMap, rc::Rc};

#[derive(Clone, Debug, Default)]
pub struct LayoutCapture(Rc<RefCell<Captured>>);

#[derive(Debug, Default)]
struct Captured {
    fragments: Vec<BoxFragment>,
    index: HashMap<(BoxId, u32, (u64, u16)), usize>,
}

impl LayoutCapture {
    pub fn take(&self) -> Vec<BoxFragment> {
        let captured = std::mem::take(&mut *self.0.borrow_mut());
        captured.fragments
    }
}

/// The fragment root built by a specialized copy path also owns its whole subtree.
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
    let (identity, number) = if let Some(owner) = owner {
        let key = (u64::from(owner.generation) << 32) | u64::from(owner.slot);
        gpui::enter_layout_fragment_path(key, &opts.frag.fragment_path)
    } else {
        (gpui::enter_layout_identity(node), 0)
    };
    (identity, owner, number)
}

/// The same transparent marker is built in recording and serving modes.
pub fn wrap(
    inner: AnyElement,
    owner: Option<BoxId>,
    number: u32,
    capture: Option<LayoutCapture>,
) -> AnyElement {
    if !gpui::document_layout_naming() {
        return inner;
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
        let id = self.inner.request_layout(window, cx);
        (id, id)
    }
    fn prepaint(
        &mut self,
        bounds: Bounds<Pixels>,
        id: &mut LayoutId,
        window: &mut Window,
        cx: &mut App,
    ) {
        if !gpui::solved_layout_measure()
            && let (Some(owner), Some(capture), Some(geometry)) = (
                self.owner,
                &self.capture,
                window.solved_fragment(*id, bounds.origin),
            )
        {
            let fragment = BoxFragment {
                owner,
                number: self.number,
                geometry,
            };
            let layout_capture: &LayoutCapture = capture;
            let mut captured = layout_capture.0.borrow_mut();
            let key = (owner, self.number, geometry.node_key());
            if let Some(&index) = captured.index.get(&key) {
                captured.fragments[index] = fragment;
            } else {
                let index = captured.fragments.len();
                captured.index.insert(key, index);
                captured.fragments.push(fragment);
            }
        }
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
