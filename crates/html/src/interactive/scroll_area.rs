//! GPUI-элемент `ScrollArea` для `overflow: auto | scroll`: держит между кадрами ручку
//! прокрутки, кадр прокручиваемого переполнения (`scroll_extent::Frame`) и состояние полос,
//! передаёт дочернему дереву неокруглённое смещение прокрутки (CSSOM View §6), после
//! измерения переполнения просит перерисовку, красит полосы и их области попадания.

use crate::style::computed::BoxStyle;
use crate::values::ValueCx;
use gpui::{AnyElement, ElementId};
mod lifecycle;
mod prepaint;
mod root_bars;
pub(crate) use root_bars::RootBars;
mod wheel;
use std::rc::Rc;

type ScrollBuilder =
    Rc<dyn Fn(&gpui::ScrollHandle, bool, bool, Option<super::scroll_extent::Frame>) -> AnyElement>;

/// Element construction of the scroll subtree, style included (`scroll_build_ns`);
/// nested scroll areas build in their own request_layout, outside this window.
fn timed_build(
    build: &ScrollBuilder,
    handle: &gpui::ScrollHandle,
    (h, v): (bool, bool),
    frame: Option<super::scroll_extent::Frame>,
) -> AnyElement {
    crate::work::time!(_build, ScrollBuildNs);
    crate::work::time_self!(_own, BuildSelfScrollNs);
    build(handle, h, v, frame)
}

/// Сохраняет ручку GPUI между кадрами и строит содержимое с прокруткой.
pub struct ScrollArea {
    pub(crate) id: ElementId,
    pub(crate) horizontal: bool,
    pub(crate) vertical: bool,
    pub(crate) style: BoxStyle,
    tree: Option<Rc<crate::dom::Element>>,
    parent_extent: Option<super::scroll_extent::Frame>,
    /// Shift chain the area is built in (`ShiftLink`): its border box and
    /// scrollport are recorded without those paint-time shifts.
    sticky: Option<crate::interactive::scroll_extent::StickyShift>,
    pub(crate) build: ScrollBuilder,
    /// Values of the document the area's style lengths come from.
    values: crate::values::ValueDoc,
    freeze_scrollbars: bool,
    root: Option<Rc<crate::document::viewport::RootScroll>>,
    animation: Rc<super::scroll_animation::Tracker>,
}

impl ScrollArea {
    pub fn new(
        id: ElementId,
        horizontal: bool,
        vertical: bool,
        build: ScrollBuilder,
        vcx: ValueCx<'_>,
    ) -> Self {
        ScrollArea {
            values: vcx.keep(),
            freeze_scrollbars: false,
            root: None,
            animation: Default::default(),
            id,
            horizontal,
            vertical,
            build,
            style: Default::default(),
            tree: None,
            parent_extent: None,
            sticky: None,
        }
    }
    pub(crate) fn with_style(mut self, style: BoxStyle, freeze: bool) -> Self {
        self.freeze_scrollbars = freeze;
        self.style = style;
        self
    }

    pub(crate) fn with_animation(mut self, tracker: Rc<super::scroll_animation::Tracker>) -> Self {
        self.animation = tracker;
        self
    }

    pub(crate) fn with_tree(
        mut self,
        e: &crate::dom::Element,
        frame: Option<&super::scroll_extent::Frame>,
    ) -> Self {
        self.parent_extent = super::scroll_extent::Frame::parent_for(frame, e.node_id);
        self.tree = Some(Rc::new(e.clone()));
        self
    }

    pub(crate) fn with_sticky(
        mut self,
        sticky: Option<crate::interactive::scroll_extent::StickyShift>,
    ) -> Self {
        self.sticky = sticky;
        self
    }

    pub(crate) fn with_root(
        mut self,
        root: Option<Rc<crate::document::viewport::RootScroll>>,
    ) -> Self {
        self.root = root;
        self
    }
}

#[derive(Clone, Default)]
struct Persistent {
    handle: gpui::ScrollHandle,
    extent: super::scroll_extent::Frame,
    interaction: super::scrollbars::interaction::Interaction,
    animation: Option<super::scroll_animation::Scroll>,
}

impl ScrollArea {
    fn animator(&self, state: &mut Persistent) -> super::scroll_animation::Scroll {
        if let Some(root) = &self.root {
            state.animation = root.animation.borrow().clone();
        }
        let animation = state.animation.get_or_insert_with(|| {
            super::scroll_animation::Scroll::new(state.handle.clone(), self.animation.clone())
        });
        animation.set_extent(self.tree.as_ref().map(|_| state.extent.clone()));
        animation.set_smooth(self.style.reset_box_layout.scroll.smooth == Some(true));
        if let Some(root) = &self.root {
            root.animation.replace(Some(animation.clone()));
        }
        animation.clone()
    }
}
