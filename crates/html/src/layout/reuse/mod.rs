//! Skipping the settled blocks of a document's flows off the screen.
//!
//! The root flow is the children of `body` (the top-level blocks when the
//! document dropped its wrappers, `document::embedded::unwrap_document`); a
//! flow's block built near the screen runs the flow of its own children
//! (`nested`). A child of a flow whose subtree after the preparation passes
//! equals the recorded one by value (`dom::same_tree`) and whose flow has the
//! same key (`FlowKey`: the root style, the `html`/`body` boxes, the
//! constraints, the host options, the generation of the font inputs) lays out
//! as in the frame of its record (Blink `LayoutResult` cache, Taffy `Cache`:
//! a result by the key of the constraint space). Such a child is not built:
//! in its place stands the exact layout leaf (`gpui::LayoutSnapshot`) of the
//! same size and margins. The skip holds only if none of its primitives would
//! reach the screen: the recorded ink (`gpui::InkSink`, with the clipped) is
//! tested at its new place before the frame's prepaint, and any miss builds
//! the frame again without stand-ins (`FlowReuse::validate`). Only inert
//! subtrees are recorded (normal flow without positioning, floats, effects,
//! hitboxes, element state, input or deferred GPUI draws), whose build moves
//! only the counters of paint keys and anchors. A record copies no subtree:
//! the element shares its children and styles with the frame tree.

pub(crate) mod band_plan;
pub(crate) mod child_plan;
mod content;
mod deferred;
mod lifted;
pub(crate) use lifted::deferred_layer;
mod far;
mod flow;
mod frame;
mod key;
mod layer;
pub(crate) mod layered;
pub(crate) mod lines;
mod narrow;
mod nested;
pub(crate) mod paragraph;
mod placeholder;
mod plain;
mod rebase;
mod record;
mod recorder;
mod replay;
mod source;
mod stats;
mod store;
#[cfg(test)]
mod tests;
mod unread_color;
mod width;

use crate::dom::{Element, Node};
use crate::layout::cx::LayoutCx;
pub(crate) use deferred::{Wait, fragment_target};
use frame::{placed, scaled};
use gpui::{Bounds, LayoutSnapshot, Pixels, Point, ScaledPixels, Window, point, px, size};
pub(crate) use key::{Counters, FlowKey};
pub(crate) use placeholder::Replay;
pub(crate) use record::Record;
use source::{Shells, Source};
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
pub(crate) use store::{Damage, Store};

/// Какой поток документа корневой: дети `body` или блоки верхнего уровня.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Root {
    Body { html: Option<u64>, body: u64 },
    TopLevel,
}

/// Повтор блоков одной сборки документа.
pub(crate) struct FlowReuse {
    store: Rc<Store>,
    /// Заместители разрешены; иначе только запись.
    allow: bool,
    /// Сборка внутри prepaint: номер кадра уже продвинут.
    drawn: bool,
    /// Не первая сборка кадра (после отказа заместителей): ключ потока и
    /// записи первая уже сверила и обновила.
    again: bool,
    doc: (usize, usize),
    root: Root,
    seen: (OnceCell<Element>, OnceCell<Element>),
    claimed: Cell<bool>,
    nested: nested::BuildFlows,
    next: RefCell<HashMap<u64, Rc<Record>>>,
    /// The flow width changes in this build (`narrow`).
    resized: Cell<bool>,
    /// Wraps of this build's blocks (`narrow`).
    narrowed: narrow::Wraps,
    /// The records this build's wrapped blocks are making, with what the frame
    /// measures of each (`recorder::Pending`): the wrap of a block knows its
    /// record by number here, and `finish` seals each in place and keeps it,
    /// so a recorded block is one allocation after the frame.
    pending: RefCell<Vec<recorder::Pending>>,
    /// The ink sinks of this build's records and replays, by number
    /// (`gpui::InkSinkList`); released when `finish` has read them.
    ink: Rc<gpui::InkSinkList>,
    /// The record whose prepaint is running (`lines::with_record`).
    open: Cell<Option<usize>>,
    /// Shells the sources of this build share (`source`).
    shells: Shells,
    placeholders: RefCell<Vec<Rc<placeholder::Slot>>>,
    next_replays: RefCell<HashMap<u64, Rc<replay::ReplayRecord>>>,
    pending_replays: RefCell<Vec<(Rc<replay::PendingReplay>, Source)>>,
    replay_slots: Cell<Vec<Rc<replay::ReplaySlot>>>,
    /// Content records replayed by this build (`content`), by owner node.
    next_contents: RefCell<HashMap<u64, Rc<content::ContentRecord>>>,
    /// Content this build wraps for recording (`content`).
    pending_contents: RefCell<Vec<content::PendingContent>>,
    /// This build emptied the image request log (`content::Content`).
    images_log: Cell<bool>,
    /// Subtree verdicts of the contents of this build (`content::inert`).
    inert: content::inert::InertLists,
    /// Far state of this build (`far`): the document's, or made with the
    /// build's first far record or claim.
    far: Cell<Option<Box<far::FrameFar>>>,
    /// Outside width reads of the far candidate being built
    /// (`Mark::shared_widths`): the flow records them here, no flag per build.
    far_widths: Cell<bool>,
    /// Far recorders of this build, at most that many records
    /// (`FlowReuse::add_far`); `FAR_DONE` once the build is finished.
    far_recorders: Cell<u16>,
    screen: Cell<Option<Bounds<ScaledPixels>>>,
    /// Маска содержимого корня кадра: повтор краски годен только под ней.
    mask: Cell<Option<Bounds<Pixels>>>,
    /// The hover the window shows in this build (`ReplayRecord::hovers_hold`).
    hover: gpui::HoverView,
}

fn find<'a>(nodes: impl Iterator<Item = &'a Node>, tag: &str) -> Option<&'a Element> {
    nodes.into_iter().find_map(|n| match n {
        Node::Element(e) if e.tag == tag => Some(e),
        _ => None,
    })
}

/// The children of the root flow of `nodes` (`Root`), and the `html`/`body`
/// boxes above them; `None` for blocks of unwrapped roots, whose styles the
/// root style folds.
fn flow_blocks(nodes: &[Node]) -> (&[Node], Option<Vec<&Element>>) {
    let (flow, roots) = match find(nodes.iter(), "html") {
        Some(html) => match find(html.children.iter(), "body") {
            Some(body) => (body.children.as_slice(), Some(vec![html, body])),
            None => (&[][..], None),
        },
        None => match find(nodes.iter(), "body") {
            Some(body) => (body.children.as_slice(), Some(vec![body])),
            None => (nodes, None),
        },
    };
    (flow, roots)
}

impl FlowReuse {
    /// Повтор для сборки дерева `nodes`: корень `html` с `body`, `body` без
    /// снятого `html` или блоки снятых обёрток.
    /// `drawn` — prepaint кадра уже начат (`Store::draw`).
    pub(crate) fn new(
        store: Rc<Store>,
        nodes: &[Node],
        allow: bool,
        drawn: bool,
        again: bool,
        hover: gpui::HoverView,
    ) -> Option<Rc<Self>> {
        let root = match find(nodes.iter(), "html") {
            Some(html) => Root::Body {
                html: Some(html.node_id),
                body: find(html.children.iter(), "body")?.node_id,
            },
            None => match find(nodes.iter(), "body") {
                Some(body) => Root::Body {
                    html: None,
                    body: body.node_id,
                },
                None => Root::TopLevel,
            },
        };
        Some(Rc::new(Self {
            store,
            allow,
            drawn,
            again,
            doc: (nodes.as_ptr() as usize, nodes.len()),
            root,
            seen: Default::default(),
            claimed: Cell::new(false),
            nested: Default::default(),
            next: Default::default(),
            resized: Cell::new(false),
            narrowed: Default::default(),
            pending: Default::default(),
            ink: Default::default(),
            open: Cell::new(None),
            shells: Shells::default(),
            placeholders: Default::default(),
            next_replays: Default::default(),
            pending_replays: Default::default(),
            replay_slots: Default::default(),
            next_contents: Default::default(),
            pending_contents: Default::default(),
            images_log: Cell::new(false),
            inert: Default::default(),
            far: Default::default(),
            far_widths: Cell::new(false),
            far_recorders: Cell::new(0),
            screen: Cell::new(None),
            mask: Cell::new(None),
            hover,
        }))
    }

    /// Элемент этого документа на пути к потоку: запомнить `html` и `body`.
    pub(crate) fn observe(&self, e: &Element, cx: &LayoutCx) {
        let Root::Body { html, body } = self.root else {
            return;
        };
        if cx.contracts.document_root != Some(self.doc) || self.claimed.get() {
            return;
        }
        // Первое появление: потомки с тем же адресом (копии) не в счёт.
        if Some(e.node_id) == html && self.seen.0.get().is_none() {
            let _ = self.seen.0.set(key::box_only(e));
        } else if e.node_id == body && self.seen.1.get().is_none() {
            let _ = self.seen.1.set(key::box_only(e));
        }
    }
}

impl crate::layout::cx::WidthSink for FlowReuse {
    fn note(&self) {
        self.far_widths.set(true);
    }
}

/// Добавить в конец списка в ячейке, не держа её заём.
fn push_cell<T>(cell: &Cell<Vec<T>>, value: T) {
    let mut all = cell.take();
    all.push(value);
    cell.set(all);
}

fn push<T>(cell: &RefCell<Vec<T>>, value: T) {
    let mut all = cell.take();
    all.push(value);
    cell.replace(all);
}
