//! CSS Pseudo 4 first-line inheritance. Use the paragraph's own line breaker
//! for the first cut and its aligned line boxes for the reserved height.

use super::Split;
use crate::hooks::Hooks;
use crate::text::paragraph::FirstLineBreak;
use gpui::{AnyElement, App, AvailableSpace, Bounds, LayoutId, Pixels, Style, Window, px, size};
use std::cell::RefCell;
use std::rc::Rc;

pub(super) struct FirstLine(pub(super) Split);

#[derive(Clone)]
pub(super) struct Cut {
    width: Pixels,
    at: usize,
    height: Pixels,
    boundary: FirstLineBreak,
}

fn measure(build: &Split, width: Pixels, window: &mut Window, cx: &mut App) -> Cut {
    let space = size(AvailableSpace::Definite(width), AvailableSpace::MinContent);
    let mut boundary = FirstLineBreak::default();
    // The outer Taffy engine is measuring the host. Use an independent tree
    // for both passes. No layout id of the probe escapes to prepaint.
    let probe = |at, report: FirstLineBreak, window: &mut Window, cx: &mut App| {
        window.with_nested_layout(|win| {
            let height = build(at, width, report.clone())
                .layout_as_root(space, win, cx)
                .height;
            report.finish_row(win);
            height
        })
    };
    let mut height = probe(usize::MAX, boundary.clone(), window, cx);
    let at = boundary.freeze();
    if at != usize::MAX {
        // Later lines revert to the ordinary style. Their wraps, struts and
        // aligned atoms all participate in the final block size.
        height = probe(at, boundary.clone(), window, cx);
    }
    Cut {
        width,
        at,
        height,
        boundary,
    }
}

impl Hooks for FirstLine {
    type Layout = Rc<RefCell<Option<Cut>>>;
    type Prepaint = AnyElement;

    fn request_layout(&mut self, window: &mut Window, _: &mut App) -> (LayoutId, Self::Layout) {
        let build = self.0.clone();
        let saved = Rc::new(RefCell::new(None::<Cut>));
        let last = saved.clone();
        let layout_id = window.request_measured_layout(
            Style::default(),
            move |known, available, window, cx| {
                let width = known.width.unwrap_or(match available.width {
                    AvailableSpace::Definite(w) => w,
                    _ => window.viewport_size().width,
                });
                let cut = last
                    .take()
                    .filter(|c| c.width == width)
                    .unwrap_or_else(|| measure(&build, width, window, cx));
                let height = cut.height;
                last.replace(Some(cut));
                size(width, height)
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
            .take()
            .filter(|c| c.width == width || width <= px(0.))
            .unwrap_or_else(|| measure(&self.0, width, window, cx));
        let mut child = (self.0)(cut.at, width, cut.boundary);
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
