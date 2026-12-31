//! CSS-правила обхода детей коробки внутри её GPUI эффектов и clips.

use super::below::Below;
use super::*;
use gpui::{AnyElement, App, ChildPaintContext, ChildPainter, Div, PaintChildren};

#[derive(Default)]
struct Policy {
    atomic: bool,
    /// A stacking context: the boxes below its flow.
    stacking: Option<Rc<Below>>,
}

pub fn atomic(div: Div) -> Div {
    box_policy(div, true, false)
}

pub fn box_policy(div: Div, atomic: bool, stacking: bool) -> Div {
    if atomic || stacking {
        let stacking = stacking.then(Rc::default);
        div.paint_children_with(ChildPainter(Rc::new(Policy { atomic, stacking })))
    } else {
        div
    }
}

pub(super) fn default_painter() -> ChildPainter {
    ChildPainter(Rc::new(Policy::default()))
}

impl PaintChildren for Policy {
    fn enter_prepaint(self: Rc<Self>, window: &mut Window) {
        if let Some(below) = &self.stacking {
            below.enter(window);
        }
    }

    fn leave_prepaint(&self, window: &mut Window) {
        if self.stacking.is_some() {
            Below::leave(window);
        }
    }

    fn paint(
        &self,
        context: &ChildPaintContext<'_>,
        children: &mut dyn Iterator<Item = &mut AnyElement>,
        window: &mut Window,
        cx: &mut App,
    ) {
        match crate::paint::raster::background(context, window) {
            Some(background) => window.with_raster_context(Some(background), |window| {
                paint(self, context, children, window, cx);
            }),
            None => paint(self, context, children, window, cx),
        }
    }
}

fn paint(
    policy: &Policy,
    context: &ChildPaintContext<'_>,
    children: &mut dyn Iterator<Item = &mut AnyElement>,
    window: &mut Window,
    cx: &mut App,
) {
    super::segments::remember_clips(window);
    let translucent = (context.style.opacity).is_some_and(|opacity| opacity < 1.0);
    let stacking = policy.stacking.is_some() || translucent;
    // A stacking context collects its own positioned boxes also where the
    // queue of the context around it cannot be reached (inside a group with
    // a scene of its own): nothing leaves it.
    let pass = current(window).filter(|pass| stacking || pass.is_open(window));
    if let Some(pass) = pass {
        let guard = (stacking || policy.atomic).then(|| pass.open(window));
        if let Some(below) = &policy.stacking {
            below.drain(window, cx);
        }
        for child in children {
            child.paint(window, cx);
        }
        if let Some(guard) = guard {
            if stacking {
                pass.drain(guard.depth(), window, cx);
            } else {
                pass.finish_atomic(guard.depth(), window, cx);
            }
        }
    } else {
        if let Some(below) = &policy.stacking {
            below.drain(window, cx);
        }
        fallback(children, window, cx);
    }
}

// Список fallback не занимает стек каждого открытого CSS collector.
#[inline(never)]
fn fallback(
    children: &mut dyn Iterator<Item = &mut AnyElement>,
    window: &mut Window,
    cx: &mut App,
) {
    let mut late = Vec::new();
    for child in children {
        if child.paint_metadata().is_some_and(deferred::positioned) {
            late.push(child);
        } else {
            child.paint(window, cx);
        }
    }
    for child in late {
        child.paint(window, cx);
    }
}
