//! Boxes whose geometry their placement decides, not layout, give it to the range of the
//! scrollport prepainting them (CSS Overflow 3 §2.2): the one entry for every placement
//! route (`LatePlace` of every positioning layer, the paragraph's overlays), and the same
//! rule as layout's producers when `Frame::settle` joins them to layout's rectangle.
//!
//! TRANSITIONAL(oof-placement-in-layout): once out-of-flow placement moves into layout
//! (Taffy `oof` placing these boxes at their static positions), layout's own rectangle
//! holds them and this entry goes away.

use super::Frame;
use gpui::{Bounds, Pixels, Point, Window};
use std::{cell::Cell, rc::Rc};

/// The receiver a scrollport opens around its content's prepaint
/// (`Window::with_prepaint_receiver`): its frame, and how far the scroll offset shifts
/// the content being prepainted.
struct Receiver {
    frame: Frame,
    scrolled: Cell<Point<Pixels>>,
}

/// Prepaint a scrollport's content with `frame` receiving the boxes placed in it, the
/// content shifted by `scrolled` (the scroll offset as its prepaint applies it, physical).
pub(crate) fn within<R>(
    frame: &Frame,
    scrolled: Point<Pixels>,
    window: &mut Window,
    f: impl FnOnce(&mut Window) -> R,
) -> R {
    let receiver = Rc::new(Receiver {
        frame: frame.clone(),
        scrolled: Cell::new(scrolled),
    });
    window.with_prepaint_receiver(receiver, f)
}

/// Prepaint content its scrollport's offset reaches shifted by `delta` more (a projected
/// child of a reversed scrollport, `projection::Projected`).
pub(crate) fn shifted<R>(
    delta: Point<Pixels>,
    window: &mut Window,
    f: impl FnOnce(&mut Window) -> R,
) -> R {
    let receiver = window.prepaint_receiver::<Receiver>();
    let by = |d: Point<Pixels>| {
        if let Some(r) = &receiver {
            r.scrolled.set(r.scrolled.get() + d);
        }
    };
    by(delta);
    let result = f(window);
    by(-delta);
    result
}

/// A box placed after layout: `key` names it for the life of its frame tree (a box
/// prepainted again replaces its rectangle, one not prepainted keeps it), `rect` is what
/// it reaches (its border box with the overflow it shows, `layout_overflow_contribution`)
/// where its prepaint puts it; it is kept unscrolled, so the range does not follow the
/// scroll offset.
pub(crate) fn report(window: &Window, key: u64, rect: Bounds<Pixels>) {
    if let Some(r) = window.prepaint_receiver::<Receiver>() {
        let rect = Bounds {
            origin: rect.origin - r.scrolled.get(),
            size: rect.size,
        };
        let placed: &std::cell::RefCell<std::collections::HashMap<u64, Bounds<Pixels>>> =
            &r.frame.placed;
        placed.borrow_mut().insert(key, rect);
    }
}

impl Frame {
    /// The placed boxes as a scroll container's scrollable overflow rectangle, physical and
    /// relative to its padding box, whose origin lies at `origin` in layout coordinates:
    /// each measured from the scroll origin (`contribution_from_origin`), with the end
    /// padding past it (`with_end_padding`), physical again (`mirrored`), as Taffy's
    /// producers give layout's rectangle.
    pub(super) fn placed_overflow(
        &self,
        origin: Point<Pixels>,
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
        self.placed.borrow().values().fold(None, |acc, rect| {
            let size = taffy::Size {
                width: f32::from(rect.size.width),
                height: f32::from(rect.size.height),
            };
            let location = taffy::Point {
                x: f32::from(rect.origin.x - origin.x),
                y: f32::from(rect.origin.y - origin.y),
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
