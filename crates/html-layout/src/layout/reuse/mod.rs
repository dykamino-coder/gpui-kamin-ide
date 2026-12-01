//! Пропуск устоявшихся блоков корневого потока документа вне экрана.
//!
//! Корневой поток — дети `body`, а если стандартный документ снял обёртки
//! `html`/`body` (`document::embedded::unwrap_document`), то сами блоки
//! верхнего уровня. Блочный ребёнок потока, чьё поддерево после проходов
//! подготовки равно по значениям записанному (`dom::same_tree`) и чей поток
//! имеет тот же ключ (`FlowKey`: стиль корня, коробки `html`/`body`,
//! ограничения, опции хоста, поколение шрифтовых входов), раскладывается так
//! же, как в кадре записи (Blink `LayoutResult` cache, Taffy `Cache`:
//! результат по ключу пространства ограничений). Такой ребёнок не
//! собирается: на его месте точный лист раскладки (`gpui::LayoutSnapshot`)
//! того же размера и полей. Пропуск допустим, только если ни один его
//! примитив не попал бы на экран: записанные чернила (`gpui::InkSink`, с
//! отсечёнными) на новом месте проверяются до prepaint кадра, и любой промах
//! собирает кадр заново без заместителей (`FlowReuse::validate`).
//! Записываются только инертные поддеревья: обычный поток без
//! позиционирования, флоатов и эффектов, без hitbox, состояния элементов,
//! ввода и отложенных отрисовок GPUI, и сборка которых меняет лишь счётчики
//! ключей краски и якорей. Запись не копирует поддерево: элемент делит детей
//! и стили с деревом кадра, а лист — несколько чисел.

pub(crate) mod band_plan;
test_pub_mod! { pub(crate) mod child_plan; }
mod content;
mod deferred;
mod lifted;
pub(crate) use layer::{FarSkipped, far_paint};
pub use lifted::deferred_layer;
mod far;
mod flow;
mod flows;
mod frame;
mod key;
mod layer;
pub(crate) mod layered;
pub(crate) mod lines;
mod narrow;
pub mod paragraph;
mod placeholder;
mod plain;
mod rebase;
mod record;
mod recorder;
test_pub_mod! { mod replay; }
mod source;
mod stats;
pub use stats::REFUSALS;
mod store;
#[cfg(test)]
mod tests;
mod unread_color;
mod width;

use crate::dom::{Element, Node};
use crate::layout::cx::LayoutCx;
pub use deferred::{Wait, fragment_target};
use frame::{placed, scaled};
use gpui::{Bounds, LayoutSnapshot, Pixels, Point, ScaledPixels, Window, point, px, size};
pub use key::Counters;
pub(crate) use key::FlowKey;
pub(crate) use placeholder::Replay;
pub(crate) use record::Record;
use source::{Shells, Source};
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
pub use store::{Damage, Store};

/// Какой поток документа корневой: дети `body`, блоки верхнего уровня или,
/// у документа под корневым скроллером, блоки снятых обёрток внутри
/// анонимного бокса окна (`html-viewport`).
#[derive(Clone, Copy, Debug, PartialEq)]
enum Root {
    Body {
        html: Option<u64>,
        body: u64,
    },
    TopLevel,
    /// The children of the window box, by the address and length of the list:
    /// the anonymous box has no node of its own to name it.
    Viewport {
        flow: (usize, usize),
    },
}

/// The nodes under the window box of a document under its root scroller
/// (`document::viewport::wrap`), else `nodes`: the root flow is found below
/// it, as Blink finds the root flow below its `LayoutView`.
fn under_viewport(nodes: &[Node]) -> (&[Node], bool) {
    match nodes {
        [Node::Element(e)] if e.tag == "html-viewport" => (e.children.as_slice(), true),
        _ => (nodes, false),
    }
}

/// Повтор блоков одной сборки документа.
pub struct FlowReuse {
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
    /// Outside width reads of the far candidate being built (`Mark::shared_widths`).
    far_widths: Cell<bool>,
    /// Far recorders of this build (`FlowReuse::add_far`); `FAR_DONE` once it is finished.
    far_recorders: Cell<u16>,
    screen: Cell<Option<Bounds<ScaledPixels>>>,
    /// Маска содержимого корня кадра: повтор краски годен только под ней.
    mask: Cell<Option<Bounds<Pixels>>>,
    /// The hover the window shows in this build (`ReplayRecord::hovers_hold`).
    hover: gpui::HoverView,
    /// The seat of a nested flow open in this build (`FlowCx::seat`).
    seats: flow::Seats,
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
    let nodes = under_viewport(nodes).0;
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
    pub fn new(
        store: Rc<Store>,
        nodes: &[Node],
        allow: bool,
        drawn: bool,
        again: bool,
        hover: gpui::HoverView,
    ) -> Option<Rc<Self>> {
        let (top, wrapped) = under_viewport(nodes);
        let root = match find(top.iter(), "html") {
            Some(html) => Root::Body {
                html: Some(html.node_id),
                body: find(html.children.iter(), "body")?.node_id,
            },
            None => match find(top.iter(), "body") {
                Some(body) => Root::Body {
                    html: None,
                    body: body.node_id,
                },
                None if wrapped => Root::Viewport {
                    flow: (top.as_ptr() as usize, top.len()),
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
            seats: Default::default(),
        }))
    }

    /// Элемент этого документа на пути к потоку: запомнить `html` и `body`.
    pub fn observe(&self, e: &Element, cx: &LayoutCx) {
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
