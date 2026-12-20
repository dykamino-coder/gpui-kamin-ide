//! Paint ownership for draws lifted outside the root document layer.
//!
//! Each viewport-fixed draw records commands at its existing z-order position.
//! A replay keeps that layer slot; a paint-only edit changes the owner there,
//! instead of rebuilding the root because its layer does not own the draw.
//! Draws moving with a scroll node keep its primitive replay path: a retained
//! layer inside that node would disable scroll replay.
use super::Store;
use crate::hooks::{IntoHooked, Wrap};
use gpui::{AnyElement, App, Bounds, LayerHandle, Pixels, Window};
use std::rc::Rc;

pub fn deferred_layer(el: AnyElement, cx: &crate::layout::cx::LayoutCx) -> AnyElement {
    let Some(flow) = &cx.contracts.reuse else {
        return el;
    };
    if cx.contracts.document_root != Some(flow.doc) {
        return el;
    }
    Lifted {
        child: el,
        store: flow.store.clone(),
    }
    .hooked()
}

struct Lifted {
    child: AnyElement,
    store: Rc<Store>,
}
impl Wrap for Lifted {
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }
    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let (_, recorded) = window.record_scene_layer(None, |window| self.child.paint(window, cx));
        if let gpui::RecordedLayer::Layer(layer) = recorded {
            window.paint_scene_layer(&layer);
            // A layer copied into frames (groups, backdrops) replays from the
            // rendered frame's copy here: it keeps the rebuild path until its
            // draw replays from the layer as written.
            if !layer.content().copied()
                && layer.content().bounds().is_some_and(|b| {
                    let mask = window.content_mask().bounds.scale(window.scale_factor());
                    !b.intersect(&mask).is_empty()
                })
            {
                self.store.layer.lifted.borrow_mut().push(layer);
            }
        }
    }
}

impl Store {
    /// Current root and lifted layers, without retaining their old content.
    pub fn visit_scene_layers(&self, mut visit: impl FnMut(&LayerHandle)) {
        if let Some(root) = self.scene_layer() {
            visit(&root);
        }
        for layer in self.layer.lifted.borrow().iter() {
            visit(layer);
        }
    }

    /// The layer owning this box, including draws painted after the root.
    /// Missing owners still use the root's existing offscreen/band checks.
    pub fn owner_layer(&self, owner: u64) -> Option<LayerHandle> {
        let root = self.scene_layer()?;
        let owner = u32::try_from(owner).ok()?;
        let holds = |l: &LayerHandle| l.painter(owner).is_some() || l.holds_group_root(owner);
        let layers = self.layer.lifted.borrow();
        let mut found = std::iter::once(&root)
            .chain(layers.iter())
            .filter(|l| holds(l));
        let layer = found.next().cloned();
        if found.next().is_some() {
            return None;
        }
        Some(layer.unwrap_or(root))
    }

    /// The layer holding the host runs of `owner` (`gpui::Window::with_host_run`):
    /// `Ok(None)` when no layer holds any, the element painted nothing there;
    /// `Err` without a layer, or when several hold them.
    pub fn host_layer(&self, owner: u32) -> Result<Option<LayerHandle>, &'static str> {
        let root = self.scene_layer().ok_or("no scene layer")?;
        let layers = self.layer.lifted.borrow();
        let mut found = std::iter::once(&root)
            .chain(layers.iter())
            .filter(|l| !l.host_keys(owner).is_empty());
        let layer = found.next().cloned();
        if found.next().is_some() {
            return Err("several layers hold its runs");
        }
        Ok(layer)
    }
}
