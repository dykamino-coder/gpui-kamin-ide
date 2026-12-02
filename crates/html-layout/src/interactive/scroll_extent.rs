//! Owner of an HTML scrollport's scrollable overflow (CSS Overflow 3 §2.2): layout computes
//! the scroll container's scrollable overflow rectangle (Taffy, every descendant through its
//! ancestors' clips), `Frame::settle` turns it into the scroll range, and a transparent
//! overflow proxy projects that range into GPUI's native scroll range. Read from
//! descendants at prepaint: scroll-snap areas, and boxes whose placement, not layout,
//! decides their geometry (`placed`). Also the bar, gutter and decoration clip decisions.
pub mod classic;
mod geometry;
mod snap;
use crate::dom::Element;
use crate::layout::probe::Sink;
use crate::style::computed::Computed;
use gpui::{Bounds, Pixels, Point, Size, px, size};
use std::{cell::Cell, rc::Rc};

/// What layouts learned of a scrollport's bars: whether one measured its
/// range (until then the viewport guesses its bar), why layout does not
/// decide its bars (`classic::layout_axes`), and the inputs whose change
/// (bars layout did not decide) lays the roots out again in the same draw,
/// one per layout again, as one bar can bring the other. decided: the axes
/// whose bar layout decides; the measured range only checks those.
#[derive(Default)]
struct Settling {
    settled: Cell<bool>,
    refusal: Cell<Option<&'static str>>,
    decided: Cell<[bool; 2]>,
    inputs: [gpui::LayoutInputId; 3],
}

#[derive(Clone)]
pub struct Frame {
    snaps: Sink<(u64, snap::Area)>,
    extent: Rc<Cell<Size<Pixels>>>,
    marker: Sink<()>,
    root: Rc<Cell<Option<u64>>>,
    viewport: Rc<Cell<bool>>,
    snapped: Rc<Cell<bool>>,
    bars: Rc<Cell<[bool; 2]>>,
    reverse: Rc<Cell<[bool; 2]>>,
    handle: Rc<std::cell::RefCell<Option<gpui::ScrollHandle>>>,
    scale: Rc<Cell<f32>>,
    reserved: Rc<Cell<[f32; 2]>>,
    range: Rc<Cell<[f32; 2]>>,
    insets: Rc<Cell<[f32; 4]>>,
    native_reserved: Rc<Cell<[f32; 2]>>,
    decoration_clip: Rc<Cell<Option<gpui::ContentMask<Pixels>>>>,
    settling: Rc<Settling>,
    /// Boxes placed after layout in this scrollport (`placed`), by key.
    placed: Rc<std::cell::RefCell<placed::Set>>,
    placed_sources: Rc<Cell<placed::Sources>>,
}
impl Default for Frame {
    fn default() -> Self {
        Self {
            snaps: Sink::default(),
            extent: Rc::new(Cell::new(size(px(0.0), px(0.0)))),
            marker: Sink::default(),
            root: Rc::new(Cell::new(None)),
            viewport: Rc::default(),
            snapped: Rc::default(),
            bars: Rc::default(),
            reverse: Rc::default(),
            handle: Rc::default(),
            scale: Rc::new(Cell::new(1.0)),
            reserved: Rc::default(),
            range: Rc::default(),
            insets: Rc::default(),
            native_reserved: Rc::default(),
            decoration_clip: Rc::default(),
            settling: Rc::default(),
            placed: Rc::default(),
            placed_sources: Rc::default(),
        }
    }
}
impl Frame {
    pub(super) fn set_handle(&self, handle: gpui::ScrollHandle, scale: f32) {
        self.scale.set(scale);
        *self.handle.borrow_mut() = Some(handle);
    }

    pub(crate) fn layout_inputs(&self) -> [gpui::LayoutInputId; 3] {
        self.settling.inputs
    }
    pub(crate) fn bars(&self) -> [bool; 2] {
        self.bars.get()
    }
    pub(super) fn insets(&self) -> [f32; 4] {
        self.insets.get()
    }
    pub(super) fn range(&self) -> [f32; 2] {
        self.range.get()
    }
    pub(super) fn set_decoration_clip(&self, clip: gpui::ContentMask<Pixels>) {
        self.decoration_clip.set(Some(clip));
    }
    pub(super) fn begin(&self, root: Option<&Element>) -> Option<Self> {
        self.snaps.take();
        self.marker.take();
        self.root.set(root.map(|e| e.node_id));
        self.viewport
            .set(root.is_some_and(|e| e.tag == "html-viewport"));
        // The range is the content layout measured (`settle`, after the
        // prepaint): the scroller keeps the offset asked for until then
        // (CSSOM View: a scroll position is clamped to the scrolling area
        // layout gives).
        if let Some(handle) = self.handle.borrow().as_ref() {
            handle.measure_range_after_prepaint(root.is_some());
        }
        root.map(|_| self.clone())
    }
}

pub(crate) mod placed;
mod probes;
pub mod projection;
mod settle;
pub(crate) use probes::{decoration_clip, viewport_decoration};
pub use probes::{marker, probe};
pub use projection::{project, projection};

#[cfg(test)]
mod tests;

impl Frame {
    /// The placed boxes as a scroll container's scrollable overflow rectangle, physical and
    /// relative to its padding box:
    /// each measured from the scroll origin (`contribution_from_origin`), with the end
    /// padding past it (`with_end_padding`), physical again (`mirrored`), as Taffy's
    /// producers give layout's rectangle.
    fn placed_overflow(
        &self,
        _origin: Point<Pixels>,
        padding_box: [f32; 2],
        padding: [f32; 4],
        reversed: [bool; 2],
    ) -> Option<taffy::Rect<f32>> {
        let area = taffy::Size {
            width: padding_box[0],
            height: padding_box[1],
        };
        let reversed = taffy::Size {
            width: reversed[0],
            height: reversed[1],
        };
        let padding = taffy::Rect {
            left: padding[0],
            top: padding[1],
            right: padding[2],
            bottom: padding[3],
        };
        let visible = taffy::Point {
            x: taffy::Overflow::Visible,
            y: taffy::Overflow::Visible,
        };
        self.placed.borrow().rects.values().fold(None, |acc, rect| {
            let size = taffy::Size {
                width: f32::from(rect.size.width),
                height: f32::from(rect.size.height),
            };
            let location = taffy::Point {
                x: f32::from(rect.origin.x),
                y: f32::from(rect.origin.y),
            };
            let own = taffy::Rect {
                left: 0.0,
                top: 0.0,
                right: size.width,
                bottom: size.height,
            };
            let from_origin = taffy::contribution_from_origin(
                location,
                size,
                taffy::Rect::ZERO,
                own,
                area,
                reversed,
                visible,
                taffy::style::Contain::default(),
                true,
            );
            if from_origin == taffy::Rect::ZERO {
                return acc;
            }
            let rect = taffy::mirrored(
                taffy::with_end_padding(from_origin, padding, reversed),
                area,
                reversed,
            );
            Some(acc.map_or(rect, |a: taffy::Rect<f32>| taffy::Rect {
                left: a.left.min(rect.left),
                top: a.top.min(rect.top),
                right: a.right.max(rect.right),
                bottom: a.bottom.max(rect.bottom),
            }))
        })
    }
}
