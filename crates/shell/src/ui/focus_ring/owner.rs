//! Прозрачный адаптер: хэндл готов до layout строки, lease принадлежит
//! element state GPUI. Replay переносит state без повторного render.

use super::registry::{self, Lease};
use gpui::{
    App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, Interactivity, LayoutId,
    Pixels, SharedString, StyleRefinement, Window, prelude::*,
};
use std::sync::Arc;

pub struct Owner<E> {
    inner: Option<E>,
    id: String,
    lease: Option<Arc<Lease>>,
}

impl<E> Owner<E> {
    pub(super) fn new(inner: E, id: &str) -> Self {
        Self {
            inner: Some(inner),
            id: id.to_string(),
            lease: None,
        }
    }
}

impl<E: Styled> Styled for Owner<E> {
    fn style(&mut self) -> &mut StyleRefinement {
        self.inner.as_mut().unwrap().style()
    }
}
impl<E: ParentElement> ParentElement for Owner<E> {
    fn extend(&mut self, elements: impl IntoIterator<Item = gpui::AnyElement>) {
        self.inner.as_mut().unwrap().extend(elements);
    }
}
impl<E: InteractiveElement> InteractiveElement for Owner<E> {
    fn interactivity(&mut self) -> &mut Interactivity {
        self.inner.as_mut().unwrap().interactivity()
    }
}
impl<E: StatefulInteractiveElement> StatefulInteractiveElement for Owner<E> {}

impl<E: Element + InteractiveElement> IntoElement for Owner<E> {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

impl<E: Element + InteractiveElement> Element for Owner<E> {
    type RequestLayoutState = E::RequestLayoutState;
    type PrepaintState = E::PrepaintState;

    fn paint_boundary(&self) -> bool {
        self.inner.as_ref().unwrap().paint_boundary()
    }
    fn dispatch_node(&self) -> bool {
        self.inner.as_ref().unwrap().dispatch_node()
    }
    fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
        self.inner.as_ref().unwrap().paint_metadata()
    }
    fn id(&self) -> Option<ElementId> {
        self.inner
            .as_ref()
            .unwrap()
            .id()
            .or_else(|| Some(SharedString::from(format!("focus-ring-owner:{}", self.id)).into()))
    }
    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        self.inner.as_ref().unwrap().source_location()
    }
    fn a11y_role(&self) -> Option<gpui::accesskit::Role> {
        self.inner.as_ref().unwrap().a11y_role()
    }
    fn write_a11y_info(&self, node: &mut gpui::accesskit::Node) {
        self.inner.as_ref().unwrap().write_a11y_info(node);
    }
    fn a11y_synthetic_children(
        &mut self,
        paint: &mut Self::PrepaintState,
        builder: &mut gpui::A11ySubtreeBuilder,
    ) {
        self.inner
            .as_mut()
            .unwrap()
            .a11y_synthetic_children(paint, builder);
    }
    fn request_layout(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, Self::RequestLayoutState) {
        self.lease = Some(registry::own(&self.id, cx));
        let handle = registry::lookup(&self.id).unwrap();
        self.inner = Some(self.inner.take().unwrap().track_focus(&handle));
        self.inner
            .as_mut()
            .unwrap()
            .request_layout(id, inspector, window, cx)
    }
    fn prepaint(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        layout: &mut Self::RequestLayoutState,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::PrepaintState {
        let lease = self.lease.take().unwrap();
        window.with_element_state::<Arc<Lease>, _>(id.unwrap(), |_, _| ((), lease));
        self.inner
            .as_mut()
            .unwrap()
            .prepaint(id, inspector, bounds, layout, window, cx)
    }
    fn paint(
        &mut self,
        id: Option<&GlobalElementId>,
        inspector: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        layout: &mut Self::RequestLayoutState,
        paint: &mut Self::PrepaintState,
        window: &mut Window,
        cx: &mut App,
    ) {
        self.inner
            .as_mut()
            .unwrap()
            .paint(id, inspector, bounds, layout, paint, window, cx);
    }
}
