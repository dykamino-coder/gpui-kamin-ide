//! KaminIDE patch: the record of a window's solved layouts (`crate::solved`):
//! what a frame laid out, by identity, for frames that lay nothing out.

use gpui_util::collections::FxHashMap;
use std::any::Any;
use std::cell::RefCell;
use std::rc::Rc;

/// A node's solved geometry in its parent's coordinates, unrounded physical
/// pixels: the absolute place and the device-pixel rounding are the frame's
/// (they move with scrolling and with the placement of nested trees).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct SolvedNode {
    pub(crate) location: [f32; 2],
    pub(crate) size: [f32; 2],
    /// The content shift of the node (a baseline-aligned table cell).
    pub(crate) shift: f32,
}

/// What a read asked: the answers the 20 bytes of `SolvedNode` do not hold.
#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
pub(crate) enum Read {
    ContentSize,
    Scrollbars,
    GridItemLines,
    FinalLayout,
    FinalStaticPosition,
    FinalFlexLine,
    ParentFlexLayout,
    ParentGridTracks,
    GridTracks,
    FirstContentBaseline,
    RowItemBaseline,
    OverflowContribution,
    OverflowExtent,
    ParentBoxEdges,
    LineFits,
    MeasureSize,
    Memo,
    CapChild,
    ResolveChild,
}

/// A read of node `node` at its `pass`-th layout of the frame, with its arguments.
#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
pub(crate) struct AnswerKey {
    pub(crate) node: u64,
    pub(crate) pass: u16,
    pub(crate) read: Read,
    pub(crate) args: u64,
}

#[derive(Default)]
pub(crate) struct Record {
    pub(crate) nodes: FxHashMap<(u64, u16), SolvedNode>,
    pub(crate) answers: FxHashMap<AnswerKey, Box<dyn Any>>,
    /// What a measured leaf's measures made for its paint, by leaf identity.
    pub(crate) outputs: FxHashMap<u64, Rc<dyn Any>>,
}

/// The solved layouts of the frames a window drew while recording
/// (`Window::set_solved_layout`), shared by the host with the windows that
/// serve them. Recording adds to it; the host drops it when an input of the
/// layout changes (the record has no notion of the document's inputs).
#[derive(Clone, Default)]
pub struct SolvedLayout(pub(crate) Rc<RefCell<Record>>);

impl std::fmt::Debug for SolvedLayout {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let record = self.0.borrow();
        f.debug_struct("SolvedLayout")
            .field("nodes", &record.nodes.len())
            .field("answers", &record.answers.len())
            .field("outputs", &record.outputs.len())
            .finish()
    }
}

impl SolvedLayout {
    /// Nodes with a solved geometry.
    pub fn nodes(&self) -> usize {
        self.0.borrow().nodes.len()
    }

    /// Reads answered beyond the geometry.
    pub fn answers(&self) -> usize {
        self.0.borrow().answers.len()
    }

    /// Measured leaves with outputs.
    pub fn outputs(&self) -> usize {
        self.0.borrow().outputs.len()
    }

    /// The bytes of the record's tables (entries and control bytes, not the
    /// boxed answers or the outputs they point to).
    pub fn table_bytes(&self) -> usize {
        let record = self.0.borrow();
        let entry = |key: usize, value: usize| key + value + 1;
        record.nodes.capacity()
            * entry(size_of::<(u64, u16)>(), size_of::<SolvedNode>())
            + record.answers.capacity()
                * entry(size_of::<AnswerKey>(), size_of::<Box<dyn Any>>())
            + record.outputs.capacity() * entry(size_of::<u64>(), size_of::<Rc<dyn Any>>())
    }

    /// Size of one solved node's entry: key and geometry (`SolvedNode`).
    pub const NODE_ENTRY_BYTES: usize = size_of::<(u64, u16)>() + size_of::<SolvedNode>();
}

/// Whether a window records its frames' layouts or serves them.
#[derive(Clone, Debug)]
pub enum SolvedMode {
    /// Lay out as always, and keep what each frame solved and read.
    Record(SolvedLayout),
    /// Lay nothing out: every request gets its geometry and reads their
    /// answers from the record, by identity (`with_layout_identity`).
    Serve(SolvedLayout),
}

impl SolvedMode {
    pub(crate) fn layout(&self) -> &SolvedLayout {
        match self {
            SolvedMode::Record(layout) | SolvedMode::Serve(layout) => layout,
        }
    }
}

/// What a measured leaf's measures make for its paint (the shaped lines of a
/// text), kept by a recording window when the frame ends and handed to the
/// request of the same leaf in a serving window, whose measure never runs.
pub trait LeafOutputs: 'static {
    /// The outputs of the leaf's last measures, if it made any.
    fn outputs(&self) -> Option<Rc<dyn Any>>;
    /// Take the outputs a recorded measure made.
    fn inherit(&self, outputs: &Rc<dyn Any>);
}
