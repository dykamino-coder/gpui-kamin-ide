//! KaminIDE patch: the record of a window's solved layouts (`crate::solved`):
//! what a frame laid out, by identity, for frames that lay nothing out.

use collections::FxHashMap;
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
    pub(crate) sealed: bool,
    pub(crate) outputs_only: bool,
    pub(crate) names: Option<Rc<RefCell<super::identity::Names>>>,
    pub(crate) flow_output_mismatches: u64,
    pub(crate) nodes: FxHashMap<(u64, u16), SolvedNode>,
    pub(crate) answers: FxHashMap<AnswerKey, Box<dyn Any>>,
    /// What a measured leaf's measures made for its paint, by leaf identity.
    pub(crate) outputs: FxHashMap<u64, Output>,
}

pub(crate) struct Output {
    pub(crate) value: Rc<dyn Any>,
    pub(crate) report: OutputHeapReporter,
    pub(crate) publication: fn(&Rc<dyn Any>, &'static str, u64),
}

/// Walk an immutable leaf snapshot's owned allocations, without retaining its live leaf.
pub type OutputHeapReporter = fn(&Rc<dyn Any>, &mut crate::heap_report::HeapSink);

fn output_block(value: &Rc<dyn Any>, sink: &mut crate::heap_report::HeapSink) {
    let value = &**value;
    let header = (2 * size_of::<usize>()).next_multiple_of(std::mem::align_of_val(value));
    let align = std::mem::align_of_val(value).max(align_of::<usize>());
    sink("layout/solved/leaf-values", (value as *const dyn Any).cast::<u8>().wrapping_sub(header),
        (header + std::mem::size_of_val(value)).next_multiple_of(align));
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
    /// A document-owned pass uses exact box/fragment/local identities.
    pub fn document() -> Self {
        let layout = Self::default();
        layout.0.borrow_mut().names = Some(Rc::default());
        layout
    }

    /// Temporary leaf transport for a physical-fragment producer, without replay data.
    pub fn physical_outputs() -> Self {
        let layout = Self::document();
        layout.0.borrow_mut().outputs_only = true;
        layout
    }

    /// A publication is usable only when every flow snapshot equals its live output.
    pub fn flow_output_mismatches(&self) -> u64 {
        self.0.borrow().flow_output_mismatches
    }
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
        let mut bytes = 0;
        let mut sink = |_: &'static str, _: *const u8, n: usize| bytes += n;
        crate::heap_report::table::<((u64, u16), SolvedNode)>(
            &mut sink, "", record.nodes.capacity());
        crate::heap_report::table::<(AnswerKey, Box<dyn Any>)>(
            &mut sink, "", record.answers.capacity());
        crate::heap_report::table::<(u64, Output)>(
            &mut sink, "", record.outputs.capacity());
        bytes
    }

    /// Owned record allocations. Leaf reporters include their detached buffers;
    /// unknown host memo contents remain in the profiler's unclassified remainder.
    pub fn heap_report(&self, sink: &mut crate::heap_report::HeapSink) {
        use crate::heap_report::{boxed, counted, table};
        counted(sink, "layout/solved/record", Rc::as_ptr(&self.0));
        let record = self.0.borrow();
        table::<((u64, u16), SolvedNode)>(sink, "layout/solved/nodes", record.nodes.capacity());
        if let Some(names) = &record.names {
            counted(sink, "layout/solved/identities", Rc::as_ptr(names));
            names.borrow().heap_report(sink);
        }
        table::<(AnswerKey, Box<dyn Any>)>(sink, "layout/solved/answers", record.answers.capacity());
        table::<(u64, Output)>(sink, "layout/solved/outputs", record.outputs.capacity());
        for (key, value) in &record.answers {
            boxed(sink, "layout/solved/answer-values", &**value);
            super::heap::answer(key.read, &**value, sink);
        }
        for output in record.outputs.values() {
            output_block(&output.value, sink);
            (output.report)(&output.value, sink);
        }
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
    /// Diagnostic lifecycle at the common output transfer boundary.
    fn publication_event(&self, _event: &'static str, _identity: u64) {}
    /// Report the immutable output after its live producer has been replaced.
    fn publication_reporter(&self) -> fn(&Rc<dyn Any>, &'static str, u64) {
        |_, _, _| {}
    }
    /// Canonical equality between the live output and its detached snapshot.
    fn matches(&self, _outputs: &Rc<dyn Any>) -> bool {
        true
    }
    /// Buffers owned by the detached snapshot, beyond its Rc allocation.
    fn heap_reporter(&self) -> OutputHeapReporter {
        |_, _| {}
    }
    /// The outputs of the leaf's last measures, if it made any.
    fn outputs(&self) -> Option<Rc<dyn Any>>;
    /// Take the outputs a recorded measure made.
    fn inherit(&self, outputs: &Rc<dyn Any>);
}
