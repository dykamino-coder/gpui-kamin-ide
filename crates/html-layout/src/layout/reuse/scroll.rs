//! A scroll that leaves the recorded paint region still has the same layout
//! inputs. Keep exact leaves for blocks the previous prepaint actually culled.
//! The embedding owns one generation. Only a checked interest miss may use it.

use super::{Counters, plain};
use crate::dom::Element;
use crate::hooks::IntoHooked;
use crate::layout::options::RenderOpts;
use gpui::{
    AnyElement, Bounds, LayoutId, LayoutSnapshot, Pixels, Point, ScrollHandle, ScrollNodeId,
    Window, px,
};
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

mod element;
use element::Effects;

#[derive(Clone, Copy)]
struct Entry {
    start: Counters,
    end: Counters,
    leaf: LayoutSnapshot,
    origin: Point<Pixels>,
    overflow: Bounds<Pixels>,
}

#[derive(Default)]
pub struct Snapshots(HashMap<u64, Entry>, std::rc::Weak<Vec<crate::dom::Node>>);

#[derive(Default)]
pub struct Pass(OnceCell<Rc<Capture>>);

pub(crate) struct Capture {
    root: ScrollHandle,
    margin: Pixels,
    previous: RefCell<Snapshots>,
    requested: RefCell<HashMap<u64, (LayoutId, Counters, Counters)>>,
    used: RefCell<Vec<Rc<Slot>>>,
    next: RefCell<Snapshots>,
}

struct Slot {
    entry: Entry,
    layout: Cell<Option<LayoutId>>,
}

impl Pass {
    pub fn begin(
        &self,
        root: &ScrollHandle,
        previous: Snapshots,
        margin: Pixels,
        nodes: &Rc<Vec<crate::dom::Node>>,
    ) {
        let previous = if previous.1.as_ptr() == Rc::as_ptr(nodes) {
            previous
        } else {
            Snapshots::default()
        };
        let _ = self.0.set(Rc::new(Capture {
            root: root.clone(),
            margin: margin * 2.,
            previous: RefCell::new(previous),
            requested: Default::default(),
            used: Default::default(),
            next: RefCell::new(Snapshots(HashMap::new(), Rc::downgrade(nodes))),
        }));
    }

    pub(crate) fn capture(&self) -> Option<Rc<Capture>> {
        self.0.get().cloned()
    }

    pub fn finish(&self) -> Snapshots {
        self.0.get().map(|c| c.next.take()).unwrap_or_default()
    }

    pub(super) fn margin(&self) -> Pixels {
        self.0.get().map_or(px(0.), |c| c.margin)
    }

    pub(super) fn reused(&self) -> u64 {
        self.0.get().map_or(0, |c| c.used.borrow().len() as u64)
    }

    pub(super) fn valid(&self, window: &mut Window) -> bool {
        self.0.get().is_none_or(|capture| {
            capture.used.borrow().iter().all(|slot| {
                slot.layout.get().is_some_and(|id| {
                    window.layout_origin_unrounded(id) == slot.entry.origin
                        && window.scale_factor() == slot.entry.leaf.scale()
                })
            })
        })
    }

    pub fn block<'a>(
        &self,
        e: &'a Element,
        opts: &RenderOpts,
        out: usize,
        excluded: bool,
    ) -> Option<Block<'a>> {
        let capture = self.0.get()?;
        let cx = &opts.cx;
        if excluded
            || e.node_id == 0
            || cx.scroll.sticky.is_some()
            || ScrollNodeId::of(cx.scroll.node.as_ref()?) != ScrollNodeId::of(&capture.root)
            || cx.fragmentation.lines.is_some()
            || cx.clamp.input.is_some()
            || cx.position.oof_identities.is_some()
            || !cx.inline.trim_requests.is_empty()
            || cx.position.geometry_record.is_some()
            || cx.values.doc.get().far.draw_all.get()
            || !plain::replayable_node(e, cx.vcx())
        {
            return None;
        }
        Some(Block {
            capture: capture.clone(),
            e,
            out,
            start: Counters::read(cx),
            before: Effects::of(opts),
        })
    }
}

impl Capture {
    /// Match the div that accepted the skip to the whole block request.
    /// A descendant's or a nested layout's cull is not sufficient.
    pub(crate) fn culled(
        &self,
        id: u64,
        layout: LayoutId,
        mut rect: Bounds<Pixels>,
        window: &mut Window,
    ) {
        let Some((root, start, end)) = self.requested.borrow_mut().remove(&id) else {
            return;
        };
        let offset = window.element_offset();
        if layout != root
            || offset != self.root.offset()
            || window.scroll_node_children_offset(&self.root) != Some(offset)
        {
            return;
        }
        let Some(leaf) = window.layout_snapshot(layout) else {
            return;
        };
        rect.origin -= offset;
        let origin = window.with_absolute_element_offset(Default::default(), |w| {
            w.layout_origin_unrounded(layout)
        });
        self.next.borrow_mut().0.insert(
            id,
            Entry {
                start,
                end,
                leaf,
                origin,
                overflow: rect,
            },
        );
    }
}

pub struct Block<'a> {
    capture: Rc<Capture>,
    e: &'a Element,
    out: usize,
    start: Counters,
    before: Effects,
}

impl Block<'_> {
    pub fn replay(&self, opts: &RenderOpts) -> Option<AnyElement> {
        let id = self.e.node_id;
        let entry = self.capture.previous.borrow_mut().0.remove(&id)?;
        let (w, h) = opts.viewport;
        let visible = Bounds::new(Default::default(), gpui::size(px(w), px(h)));
        // Include the prepaint guard band of Window::far_subtree and leave
        // room for device snapping of the scroll translation.
        let keep = visible.dilate(self.capture.margin + px(w.max(h) + 2.));
        let mut rect = entry.overflow;
        rect.origin += self.capture.root.offset();
        if entry.start != self.start
            || keep.intersects(&rect)
            || plain::skip_origin(self.e, opts.cx.vcx()).is_none()
        {
            return None;
        }
        let cx = &opts.cx;
        let extent = crate::interactive::scroll_extent::FarRecord::new(
            cx.scroll.frame.as_ref(),
            id,
            &self.e.style.used(),
            None,
        );
        if extent.scrollport() {
            return None;
        }
        crate::work::add!(ScrollLeavesReused, 1);
        entry.end.write(cx);
        let slot = Rc::new(Slot {
            entry,
            layout: Cell::new(None),
        });
        self.capture.used.borrow_mut().push(slot.clone());
        self.capture.next.borrow_mut().0.insert(id, entry);
        Some(
            element::Leaf {
                slot,
                extent: Some(extent),
                id,
            }
            .hooked(),
        )
    }

    pub fn record(self, opts: &RenderOpts, out: &mut Vec<AnyElement>) {
        if out.len() != self.out + 1 || self.before != Effects::of(opts) {
            return;
        }
        gpui::note_layoutless_element();
        let child = out.pop().unwrap();
        out.push(
            element::Request {
                child,
                capture: self.capture,
                id: self.e.node_id,
                start: self.start,
                end: Counters::read(&opts.cx),
            }
            .hooked(),
        );
    }
}
