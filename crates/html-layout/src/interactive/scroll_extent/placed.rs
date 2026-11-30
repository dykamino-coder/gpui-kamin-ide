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
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
};

#[derive(Default)]
pub(crate) struct Set {
    pub rects: HashMap<(u64, u32), Bounds<Pixels>>,
    next: HashMap<u64, u32>,
}

/// Immutable source snapshots move as owned values, separately from the
/// mutable geometry table: publishing a rectangle cannot expose CSS operands.
#[derive(Default)]
pub(crate) struct Sources {
    pub previous: Vec<Rc<crate::layout::far_cull::Placed>>,
    pub far: Vec<Rc<crate::layout::far_cull::Placed>>,
    pub pending: Vec<(crate::dom::Element, Bounds<Pixels>)>,
}

/// The receiver a scrollport opens around its content's prepaint
/// (`Window::with_prepaint_receiver`): its frame, and how far the scroll offset shifts
/// the content being prepainted.
pub(crate) struct Receiver {
    frame: Frame,
    scrolled: Cell<Point<Pixels>>,
    origin: Point<Pixels>,
    visual: Point<Pixels>,
}

/// Prepaint a scrollport's content with `frame` receiving the boxes placed in it, the
/// content shifted by `scrolled` (the scroll offset as its prepaint applies it, physical).
pub(crate) fn within<R>(
    frame: &Frame,
    scrolled: Point<Pixels>,
    origin: Point<Pixels>,
    window: &mut Window,
    f: impl FnOnce(&mut Window) -> R,
) -> R {
    let receiver = Rc::new(Receiver {
        frame: frame.clone(),
        scrolled: Cell::new(scrolled),
        origin,
        visual: window.prepaint_visual_offset(),
    });
    let set: Rc<RefCell<Set>> = frame.placed.clone();
    let sources = frame.placed_sources.clone();
    window.record_prepaint_effect(Rc::new(move |_| {
        let old = std::mem::take(&mut *set.borrow_mut());
        let old_sources = sources.take();
        sources.set(Sources {
            previous: old_sources.far.clone(),
            ..Sources::default()
        });
        let set: Rc<RefCell<Set>> = set.clone();
        let sources = sources.clone();
        Box::new(move || {
            *set.borrow_mut() = old;
            sources.set(old_sources);
        })
    }));
    let result = window.with_prepaint_receiver(receiver.clone(), f);
    let far = crate::layout::far_cull::placed_finish(&receiver, window);
    let sources = frame.placed_sources.clone();
    window.record_prepaint_effect(Rc::new(move |_| {
        let old = sources.replace(Sources {
            far: far.clone(),
            ..Sources::default()
        });
        let sources = sources.clone();
        Box::new(move || sources.set(old))
    }));
    result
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

impl Receiver {
    pub(crate) fn set(&self) -> Rc<std::cell::RefCell<Set>> {
        self.frame.placed.clone()
    }
    pub(crate) fn sources(&self) -> Rc<Cell<Sources>> {
        self.frame.placed_sources.clone()
    }
    pub(crate) fn local(&self, mut rect: Bounds<Pixels>, window: &Window) -> Bounds<Pixels> {
        rect.origin -=
            self.origin + self.scrolled.get() + window.prepaint_visual_offset() - self.visual;
        rect
    }
    pub(crate) fn carry(&self, node: u64, rect: Bounds<Pixels>, window: &mut Window) {
        let fallback: Rc<RefCell<Set>> = self.set();
        let root = self.frame.root.get();
        window.record_prepaint_effect(Rc::new(move |window| {
            let set: Rc<RefCell<Set>> = window
                .prepaint_receiver::<Receiver>()
                .filter(|r| r.frame.root.get() == root)
                .map_or_else(|| fallback.clone(), |r| r.set());
            let mut state = set.borrow_mut();
            let previous = state.next.get(&node).copied();
            let fragment = previous.unwrap_or(0);
            state.next.insert(node, fragment + 1);
            let old = state.rects.insert((node, fragment), rect);
            let set: Rc<RefCell<Set>> = set.clone();
            Box::new(move || {
                let mut state = set.borrow_mut();
                if let Some(previous) = previous {
                    state.next.insert(node, previous);
                } else {
                    state.next.remove(&node);
                }
                match old {
                    Some(old) => {
                        state.rects.insert((node, fragment), old);
                    }
                    None => {
                        state.rects.remove(&(node, fragment));
                    }
                }
            })
        }));
    }
}

/// Publish this pass's fragment, measured from the receiver's padding box in
/// layout coordinates. Retained prepaint replays the same local rectangle.
pub(crate) fn report(window: &mut Window, node: u64, rect: Bounds<Pixels>) {
    if let Some(receiver) = window.prepaint_receiver::<Receiver>() {
        receiver.carry(node, receiver.local(rect, window), window);
    }
}

pub(crate) fn far(e: &crate::dom::Element, id: gpui::LayoutId, window: &mut gpui::Window) -> bool {
    let Some(receiver) = window.prepaint_receiver::<Receiver>() else {
        return true;
    };
    let root = receiver.local(
        gpui::Bounds {
            origin: window.layout_origin_unrounded(id),
            size: window.layout_size_unrounded(id),
        },
        window,
    );
    let sources = receiver.sources();
    let state = sources.take();
    let old = state
        .previous
        .iter()
        .find(|old| {
            old.source.node_id == e.node_id
                && old.root == root
                && old.viewport == window.viewport_size()
                && crate::dom::same_tree(&old.source, e)
        })
        .cloned();
    sources.set(state);
    let source = e.clone();
    let owner = receiver.frame.root.get();
    window.record_prepaint_effect(std::rc::Rc::new(move |window| {
        let sources = window
            .prepaint_receiver::<Receiver>()
            .filter(|r| r.frame.root.get() == owner)
            .map_or_else(|| sources.clone(), |r| r.sources());
        let mut state = sources.take();
        state.pending.push((source.clone(), root));
        sources.set(state);
        let sources = sources.clone();
        Box::new(move || {
            let mut state = sources.take();
            state.pending.pop();
            sources.set(state);
        })
    }));
    let Some(old) = old else { return false };
    for &(node, rect) in &old.rects {
        receiver.carry(node, rect, window);
    }
    true
}

#[cfg(test)]
mod tests;
