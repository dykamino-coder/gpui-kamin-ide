//! Единственный адаптер движка к `gpui::Element`: обёртки и пробы реализуют [`Hooks`]
//! (типизированное состояние жизненного цикла) или [`Wrap`] (один потомок, методы
//! пересылки по умолчанию) и становятся элементами через [`Hooked`].
//!
//! GPUI's `Element` requires an id, a source location, two unused id arguments
//! per phase, and `IntoElement`. Engine wrappers have no identity, so this adapter
//! provides that boilerplate once. Elements retaining GPUI state across frames
//! by `GlobalElementId` (`Transition`, `Resizable`, `ScrollArea`, `Paragraph`)
//! and `FilteredImage` (delegating to GPUI's identified `Img`) implement
//! `gpui::Element` directly.

mod paint;
#[cfg(any(test, feature = "engine-test-support"))]
#[test_pub]
pub(crate) use paint::{paint_collect, paint_inline};
mod painter;
pub(crate) use paint::BareRecords;
pub(crate) use paint::paint_atomic;
pub(crate) use paint::paint_in_line;
pub(crate) use paint::paint_left;
pub(crate) use paint::{LineCapture, deferred_movable, paint_capturing, replay_deferred_moved};
pub(crate) use paint::{
    Replay, SlotScopes, presented_hit_scopes, with_copy_area, with_copy_hits, with_copy_segment,
};
pub(crate) use paint::{
    SourceSlices, paint_source_node, paint_source_record, prepaint_source_record,
};
pub use paint::{paint_last, paint_reopen, paint_root};
pub(crate) use paint::{with_clone_hidden, with_late_jobs, with_replay_pieces};
pub use painter::{PaintOnly, Painter};

use gpui::{
    AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement,
    LayoutId, Pixels, Window,
};

/// The three gpui phases with typed state and without element ids.
pub trait Hooks: 'static {
    fn paint_boundary(&self) -> bool {
        true
    }
    fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
        None
    }
    /// The element takes a node of the dispatch tree (`gpui::Element`).
    fn dispatch_node(&self) -> bool {
        true
    }

    /// State from `request_layout`, handed to `prepaint` and `paint`.
    type Layout: 'static;
    /// State from `prepaint`, handed to `paint`.
    type Prepaint: 'static;

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, Self::Layout);

    fn prepaint(
        &mut self,
        bounds: Bounds<Pixels>,
        layout: &mut Self::Layout,
        window: &mut Window,
        cx: &mut App,
    ) -> Self::Prepaint;

    fn paint(
        &mut self,
        bounds: Bounds<Pixels>,
        layout: &mut Self::Layout,
        prepaint: &mut Self::Prepaint,
        window: &mut Window,
        cx: &mut App,
    );
}

/// A wrapper around exactly one child: every phase forwards to the child unless overridden.
pub trait Wrap: 'static {
    /// Whether the boxes inside keep to the wrapper instead of the queue of
    /// their stacking context (CSS 2.1 Appendix E). A wrapper is no box of the
    /// document: the queue holds each box with the paint environment around it
    /// (`gpui::PaintCtx`), the wrapper's included.
    fn paint_boundary(&self) -> bool {
        false
    }
    fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
        None
    }
    /// The element takes a node of the dispatch tree (`gpui::Element`).
    fn dispatch_node(&self) -> bool {
        true
    }

    fn child(&mut self) -> &mut AnyElement;

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        self.child().request_layout(window, cx)
    }

    fn prepaint(&mut self, _bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        self.child().prepaint(window, cx);
    }

    fn paint(&mut self, _bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        self.child().paint(window, cx);
    }
}

impl<T: Wrap> Hooks for T {
    fn paint_boundary(&self) -> bool {
        Wrap::paint_boundary(self)
    }
    fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
        Wrap::paint_metadata(self)
    }
    fn dispatch_node(&self) -> bool {
        Wrap::dispatch_node(self)
    }

    type Layout = ();
    type Prepaint = ();

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
        (Wrap::request_layout(self, window, cx), ())
    }

    fn prepaint(&mut self, bounds: Bounds<Pixels>, _: &mut (), window: &mut Window, cx: &mut App) {
        Wrap::prepaint(self, bounds, window, cx);
    }

    fn paint(
        &mut self,
        bounds: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        Wrap::paint(self, bounds, window, cx);
    }
}

/// The `gpui::Element` of a [`Hooks`] implementor.
pub struct Hooked<T>(pub(crate) T);

/// Conversion of a [`Hooks`] implementor into a gpui element.
pub trait IntoHooked: Hooks + Sized {
    /// The element itself, for `ParentElement::child` and friends.
    fn into_hooked(self) -> Hooked<Self> {
        Hooked(self)
    }

    /// The type-erased element.
    fn hooked(self) -> AnyElement {
        Hooked(self).into_any_element()
    }
}

impl<T: Hooks> IntoHooked for T {}

impl<T: Hooks> IntoElement for Hooked<T> {
    type Element = Self;

    fn into_element(self) -> Self {
        self
    }
}

impl<T: Hooks> Element for Hooked<T> {
    fn paint_boundary(&self) -> bool {
        self.0.paint_boundary()
    }
    fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
        self.0.paint_metadata()
    }
    fn dispatch_node(&self) -> bool {
        self.0.dispatch_node()
    }

    type RequestLayoutState = T::Layout;
    type PrepaintState = T::Prepaint;

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, T::Layout) {
        Hooks::request_layout(&mut self.0, window, cx)
    }

    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        layout: &mut T::Layout,
        window: &mut Window,
        cx: &mut App,
    ) -> T::Prepaint {
        Hooks::prepaint(&mut self.0, bounds, layout, window, cx)
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        bounds: Bounds<Pixels>,
        layout: &mut T::Layout,
        prepaint: &mut T::Prepaint,
        window: &mut Window,
        cx: &mut App,
    ) {
        Hooks::paint(&mut self.0, bounds, layout, prepaint, window, cx);
    }
}

/// Identity hooks for native elements whose frame state is keyed by `self.id`.
#[macro_export]
#[doc(hidden)]
macro_rules! keyed_element_identity {
    () => {
        fn id(&self) -> Option<gpui::ElementId> {
            Some(self.id.clone())
        }
        fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
            None
        }
    };
}
pub use crate::keyed_element_identity;
