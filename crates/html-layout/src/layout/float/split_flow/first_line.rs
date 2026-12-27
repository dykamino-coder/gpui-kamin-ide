//! CSS Pseudo 4 first-line inheritance. Use the paragraph's own line breaker
//! for the first cut and its aligned line boxes for the reserved height.

use super::Split;
use crate::hooks::Hooks;
use gpui::{AnyElement, App, AvailableSpace, Bounds, LayoutId, Pixels, Style, Window, px, size};
use std::cell::Cell;
use std::rc::Rc;

pub struct FirstLine(pub Split);

#[derive(Clone, Copy)]
pub struct Cut {
    width: Pixels,
    at: usize,
    height: Pixels,
}

fn measure(build: &Split, width: Pixels, window: &mut Window, cx: &mut App) -> Cut {
    let space = size(AvailableSpace::Definite(width), AvailableSpace::MinContent);
    let boundary = Rc::new(Cell::new(usize::MAX));
    // The outer Taffy engine is measuring the host. Use an independent tree
    // for both passes. No layout id of the probe escapes to prepaint.
    let probe = |at, report, window: &mut Window, cx: &mut App| {
        window.with_nested_layout(|win| {
            build(at, width, report)
                .layout_as_root(space, win, cx)
                .height
        })
    };
    let mut height = probe(usize::MAX, Some(boundary.clone()), window, cx);
    let at = boundary.get();
    if at != usize::MAX {
        // Later lines revert to the ordinary style. Their wraps, struts and
        // aligned atoms all participate in the final block size.
        height = probe(at, None, window, cx);
    }
    Cut { width, at, height }
}

impl Hooks for FirstLine {
    type Layout = Rc<Cell<Option<Cut>>>;
    type Prepaint = AnyElement;

    fn request_layout(&mut self, window: &mut Window, _: &mut App) -> (LayoutId, Self::Layout) {
        let build = self.0.clone();
        let saved = Rc::new(Cell::new(None::<Cut>));
        let last = saved.clone();
        let layout_id = window.request_measured_layout(
            Style::default(),
            move |known, available, window, cx| {
                let width = known.width.unwrap_or(match available.width {
                    AvailableSpace::Definite(w) => w,
                    _ => window.viewport_size().width,
                });
                let cut = last
                    .get()
                    .filter(|c| c.width == width)
                    .unwrap_or_else(|| measure(&build, width, window, cx));
                last.set(Some(cut));
                size(width, cut.height)
            },
        );
        (layout_id, saved)
    }

    fn prepaint(
        &mut self,
        bounds: Bounds<Pixels>,
        saved: &mut Self::Layout,
        window: &mut Window,
        cx: &mut App,
    ) -> AnyElement {
        let width = bounds.size.width;
        let cut = saved
            .get()
            .filter(|c| c.width == width || width <= px(0.))
            .unwrap_or_else(|| measure(&self.0, width, window, cx));
        let mut child = (self.0)(cut.at, width, None);
        child.layout_as_root(
            size(AvailableSpace::Definite(width), AvailableSpace::MinContent),
            window,
            cx,
        );
        window.with_absolute_element_offset(bounds.origin, |window| child.prepaint(window, cx));
        child
    }

    fn paint(
        &mut self,
        _: Bounds<Pixels>,
        _: &mut Self::Layout,
        child: &mut AnyElement,
        window: &mut Window,
        cx: &mut App,
    ) {
        child.paint(window, cx);
    }
}
