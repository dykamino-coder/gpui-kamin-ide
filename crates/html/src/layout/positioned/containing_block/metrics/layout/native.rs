//! Живое исходное дерево сохраняет LayoutId до единственного прохода краски.

use crate::hooks::{BareRecords, SourceSlices};
use crate::layout::fragment::geometry::Node;
use gpui::{
    AnyElement, App, Bounds, PaintRecordError, PaintSegment, PaintSegmentRecords, Pixels, Window,
};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

pub(crate) struct Native {
    root: RefCell<Option<AnyElement>>,
    layout: Node,
    extent: Bounds<Pixels>,
    phase: Cell<u8>,
    routing: Cell<Option<(Rc<[PaintSegment]>, SourceSlices)>>,
}

impl Native {
    pub(super) fn new(root: AnyElement, layout: Node, extent: Bounds<Pixels>) -> Self {
        Self {
            root: RefCell::new(Some(root)),
            layout,
            extent,
            phase: Cell::new(0),
            routing: Cell::default(),
        }
    }

    pub(crate) fn prepaint(
        &self,
        segments: Rc<[PaintSegment]>,
        slices: SourceSlices,
        paint: (Rc<[PaintSegment]>, SourceSlices),
        window: &mut Window,
        cx: &mut App,
    ) -> Result<(), PaintRecordError> {
        let context = gpui::PrepaintContext::new(window, cx);
        reblessive::Stack::new()
            .enter(|stack| self.prepaint_async(stack, segments, slices, paint, context))
            .finish()
    }

    pub(crate) async fn prepaint_async(
        &self,
        stack: &mut gpui::PrepaintStack,
        segments: Rc<[PaintSegment]>,
        slices: SourceSlices,
        paint: (Rc<[PaintSegment]>, SourceSlices),
        context: gpui::PrepaintContext<'_>,
    ) -> Result<(), PaintRecordError> {
        context
            .with(|window, _| self.layout.read(window))
            .ok_or(PaintRecordError::InvalidGeometry)?;
        if self.phase.get() != 0 {
            return Err(PaintRecordError::InvalidGeometry);
        }
        self.phase.set(1);
        let mut root = crate::hooks::SharedElement::take(&self.root);
        crate::paint::coordinator::segments::prepaint_element(
            stack,
            self.extent,
            segments,
            slices,
            root.element(),
            context,
        )
        .await?;
        self.routing.set(Some(paint));
        Ok(())
    }

    pub(crate) fn record(
        &self,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<(PaintSegmentRecords, BareRecords), PaintRecordError> {
        self.layout
            .read(window)
            .ok_or(PaintRecordError::InvalidGeometry)?;
        if self.phase.get() != 1 {
            return Err(PaintRecordError::InvalidGeometry);
        }
        self.phase.set(2);
        let (segments, slices) = self
            .routing
            .take()
            .ok_or(PaintRecordError::InvalidGeometry)?;
        let extent = slices
            .placed
            .map_or(self.extent, |placed| self.extent.union(&placed));
        crate::hooks::paint_source_record(extent, segments, slices, window, cx, |window, cx| {
            self.root.borrow_mut().as_mut().unwrap().paint(window, cx);
        })
    }
}

#[cfg(test)]
use gpui::{point, px};
#[cfg(test)]
mod tests;
