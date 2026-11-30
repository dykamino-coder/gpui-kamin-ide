//! Counters of the paint-only path of restyles (`document::revision::layer_write`,
//! `document::retained::box_repaint`): how many restyled boxes went into the scene
//! layer by a value write or a record of their own paint, and how many refused it, by
//! reason. Process-wide, read by benches; they cost one relaxed add per box.

use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

/// Boxes whose new paint was written into the layer as values.
pub static VALUES: AtomicU64 = AtomicU64::new(0);
/// Boxes queued to record their own paint again.
pub static RECORDS: AtomicU64 = AtomicU64::new(0);
/// Boxes under a block the frame skipped off the screen: neither written nor
/// recorded, their block's record takes the change.
pub static UNSEEN: AtomicU64 = AtomicU64::new(0);
/// SVG content elements (no CSS box) whose change was only in the box paint
/// groups they do not paint (background, border colours): nothing to paint.
pub static SVG_UNPAINTED: AtomicU64 = AtomicU64::new(0);
/// Boxes in the layer whose runs showed no pixel of its frame: their records
/// wait for a frame that shows them (`layout::reuse::deferred`).
pub static DEFERRED: AtomicU64 = AtomicU64::new(0);
/// Boxes whose change is not own paint (layout, other values, controls).
pub static REFUSED_NOT_PAINT: AtomicU64 = AtomicU64::new(0);
/// Boxes whose paint is not their own commands (hover, decorations, root canvas...).
pub static REFUSED_NOT_OWN: AtomicU64 = AtomicU64::new(0);
/// Restyles with no recorded layer to write into.
pub static REFUSED_NO_LAYER: AtomicU64 = AtomicU64::new(0);
/// Boxes the layer refused to record again (no run, order, transform, sprites).
pub static REFUSED_BY_LAYER: AtomicU64 = AtomicU64::new(0);

/// Updates whose markup differs in shape (`document::revision::shape`:
/// children, attributes SVG reads as they are, texts in SVG, templates or
/// MathML): the markup is parsed and built anew.
pub static REFUSED_SHAPE: AtomicU64 = AtomicU64::new(0);
/// Batches with no plan (`document::revision::plan`): the document is
/// rebuilt. Each takes one reason below.
pub static REFUSED_REBUILT: AtomicU64 = AtomicU64::new(0);
/// The revision is not quiet (diagnostics, failures, limits), the theme or
/// the source changed.
pub static REFUSED_PLAN_STATE: AtomicU64 = AtomicU64::new(0);
/// A text edit the boxes cannot take in place, or one beside a restyle.
pub static REFUSED_PLAN_TEXT: AtomicU64 = AtomicU64::new(0);
/// Batches whose damage the box executor (`document::revision::repaint::rebox`)
/// widened up to the document: its root is the document, which is built.
pub static REFUSED_DOCUMENT: AtomicU64 = AtomicU64::new(0);

/// Revisions committed by plan (`document::revision::commit`): a rebuild
/// of the document is none of them.
pub static PLAN_CLEAN: AtomicU64 = AtomicU64::new(0);
pub static PLAN_PATCHED: AtomicU64 = AtomicU64::new(0);
pub static PLAN_RESTYLED: AtomicU64 = AtomicU64::new(0);
/// Edits wholly off the screen of boxes the layer cannot record again, kept
/// with the frame until a frame shows them (`layout::reuse::Wait`): inline
/// boxes and boxes with decoration elements.
pub static DEFERRED_INLINE: AtomicU64 = AtomicU64::new(0);
pub static DEFERRED_DECORATION: AtomicU64 = AtomicU64::new(0);
/// Such edits a replay brought onto the screen: the frame was built.
pub(crate) static ARRIVED_INLINE: AtomicU64 = AtomicU64::new(0);
pub(crate) static ARRIVED_DECORATION: AtomicU64 = AtomicU64::new(0);
/// Nanoseconds spent deciding and writing the paint-only path.
pub(crate) static WRITE_NS: AtomicU64 = AtomicU64::new(0);
/// Elements a restyle of a batch probed (`revision::repaint`): the style
/// work of an edit is proportional to them.
pub static RESTYLED_ELEMENTS: AtomicU64 = AtomicU64::new(0);
/// Elements of a batch whose damage is paint only (`Damage::Paint`).
pub static DAMAGE_PAINT: AtomicU64 = AtomicU64::new(0);
/// Roots of dirty subtrees whose damage reaches layout (`Damage::Layout`).
pub static DAMAGE_LAYOUT: AtomicU64 = AtomicU64::new(0);
/// Roots of subtrees whose boxes change (`Damage::Rebox`).
pub static DAMAGE_REBOX: AtomicU64 = AtomicU64::new(0);
/// Markings of `:has()` arguments over the whole document the probes of
/// batches made (`dom::restyle_probe`): each is a pass over the document,
/// the relational cost of a restyle.
pub static HAS_MARKED: AtomicU64 = AtomicU64::new(0);
/// Subtrees whose boxes the box executor built again (`repaint::rebox`).
pub static REBOX_UNITS: AtomicU64 = AtomicU64::new(0);
/// Time of the stages of a revision's restyle, in nanoseconds: the
/// invalidation of the changed elements, the probe of their old and new
/// styles (`restyles`), the box executor (`rebox`), the commit of a plan and
/// the build of the document when no plan holds.
pub static INVALIDATION_NS: AtomicU64 = AtomicU64::new(0);
pub static PROBE_NS: AtomicU64 = AtomicU64::new(0);
pub static REBOX_NS: AtomicU64 = AtomicU64::new(0);
pub static COMMIT_NS: AtomicU64 = AtomicU64::new(0);
pub static REBUILD_NS: AtomicU64 = AtomicU64::new(0);
/// Time of a pointer move in its document (`Document::sync_pointer`): the
/// lookup of the element by its node key, and the state change of the hover.
pub static POINTER_KEYED_NS: AtomicU64 = AtomicU64::new(0);
pub static POINTER_HOVER_NS: AtomicU64 = AtomicU64::new(0);
/// Parts of a state restyle: the index of the traversal's elements the
/// probe reads (`probe_index_ns`, apart from `probe_ns`), the boxes of the
/// document the plan reads (`boxes_ns`), the marking of the elements whose
/// states change (`mark_ns`: the flat chains, the old holders) and their
/// number (`state_changes`).
pub static PROBE_INDEX_NS: AtomicU64 = AtomicU64::new(0);
pub static BOXES_NS: AtomicU64 = AtomicU64::new(0);
pub static MARK_NS: AtomicU64 = AtomicU64::new(0);
pub static STATE_CHANGES: AtomicU64 = AtomicU64::new(0);
/// Parts of the commit of a plan that adopts a new tree
/// (`revision::commit`): the new document state, the publication of its
/// box tree, the restyle of the layout records, the drop of the old revision.
pub static COMMIT_STATE_NS: AtomicU64 = AtomicU64::new(0);
pub static COMMIT_PUBLISH_NS: AtomicU64 = AtomicU64::new(0);
pub static COMMIT_REUSE_NS: AtomicU64 = AtomicU64::new(0);
pub static COMMIT_DROP_NS: AtomicU64 = AtomicU64::new(0);
/// Restyles of known elements whose records were compared over the whole
/// document (`layout::reuse::rebase`: a restyled block changed what follows
/// it in document order, or an element lay in no flow block).
pub(crate) static REBASE_ALL: AtomicU64 = AtomicU64::new(0);
/// Parts of the rebase of the records over a restyle of known elements:
/// finding the flow blocks that hold them, comparing those blocks in the two
/// trees, and deciding the records.
pub(crate) static REBASE_LOCATE_NS: AtomicU64 = AtomicU64::new(0);
pub(crate) static REBASE_COMPARE_NS: AtomicU64 = AtomicU64::new(0);
pub(crate) static REBASE_RETAIN_NS: AtomicU64 = AtomicU64::new(0);
/// The rest of the restyle of the records: the release of their sources,
/// the reset of the replays and frame-local plans, the keys and the store's
/// state after the decision.
pub(crate) static REBASE_RELEASE_NS: AtomicU64 = AtomicU64::new(0);
pub(crate) static REBASE_RESET_NS: AtomicU64 = AtomicU64::new(0);
pub(crate) static REBASE_TAIL_NS: AtomicU64 = AtomicU64::new(0);
/// Parts of the reset of the replays (`Store::reset_replays`): the kept
/// paragraphs, the child-list plans, the float-band plans.
pub(crate) static REBASE_RESET_PARAGRAPHS_NS: AtomicU64 = AtomicU64::new(0);
pub(crate) static REBASE_RESET_PLANS_NS: AtomicU64 = AtomicU64::new(0);
pub(crate) static REBASE_RESET_BANDS_NS: AtomicU64 = AtomicU64::new(0);

/// Adds the time since `since` to `counter` (one of the `*_NS` counters).
pub fn add_since(counter: &AtomicU64, since: std::time::Instant) {
    counter.fetch_add(since.elapsed().as_nanos() as u64, Relaxed);
}

#[track_caller]
pub fn note_plan(counter: &AtomicU64) {
    add(counter, 1);
}

/// Adds its lifetime to `WRITE_NS`.
pub struct Timer(std::time::Instant);

impl Timer {
    pub fn start() -> Self {
        Self(std::time::Instant::now())
    }
}

impl Drop for Timer {
    fn drop(&mut self) {
        add(&WRITE_NS, self.0.elapsed().as_nanos() as u64);
    }
}

/// Count `n` on `counter`; a refusal also goes into the DevTools `why`
/// journal as `paint_path.<name>` at the caller.
#[track_caller]
pub fn add(counter: &AtomicU64, n: u64) {
    counter.fetch_add(n, Relaxed);
    if crate::why::enabled()
        && let Some(code) = codes::refusal(counter)
    {
        crate::why::note(code, String::new);
    }
}

mod codes;
pub use codes::refuse_with;

/// `value`, counting `reason` when it is `None`.
#[track_caller]
pub fn why<T>(value: Option<T>, reason: &AtomicU64) -> Option<T> {
    if value.is_none() {
        add(reason, 1);
    }
    value
}

/// `None`, counting `reason`.
#[track_caller]
pub fn refuse<T>(reason: &AtomicU64) -> Option<T> {
    add(reason, 1);
    None
}

pub mod not_own;

/// Counters before the reasons of `REFUSED_NOT_OWN` (`not_own`) in `NAMES`.
const PATH: usize = 54;

/// The counters in the order of the names `NAMES`.
pub fn read() -> [u64; NAMES.len()] {
    let path = counters().map(|c| c.load(Relaxed));
    let reasons = not_own::read();
    std::array::from_fn(|i| if i < PATH { path[i] } else { reasons[i - PATH] })
}

/// The path's counters in the order of `NAMES`.
fn counters() -> [&'static AtomicU64; PATH] {
    [
        &VALUES,
        &RECORDS,
        &UNSEEN,
        &SVG_UNPAINTED,
        &DEFERRED,
        &REFUSED_NOT_PAINT,
        &REFUSED_NOT_OWN,
        &REFUSED_NO_LAYER,
        &REFUSED_BY_LAYER,
        &REFUSED_SHAPE,
        &REFUSED_REBUILT,
        &REFUSED_PLAN_STATE,
        &REFUSED_PLAN_TEXT,
        &REFUSED_DOCUMENT,
        &PLAN_CLEAN,
        &PLAN_PATCHED,
        &PLAN_RESTYLED,
        &DEFERRED_INLINE,
        &DEFERRED_DECORATION,
        &ARRIVED_INLINE,
        &ARRIVED_DECORATION,
        &WRITE_NS,
        &RESTYLED_ELEMENTS,
        &DAMAGE_PAINT,
        &DAMAGE_LAYOUT,
        &DAMAGE_REBOX,
        &HAS_MARKED,
        &REBOX_UNITS,
        &INVALIDATION_NS,
        &PROBE_NS,
        &REBOX_NS,
        &COMMIT_NS,
        &REBUILD_NS,
        &POINTER_KEYED_NS,
        &POINTER_HOVER_NS,
        &PROBE_INDEX_NS,
        &BOXES_NS,
        &MARK_NS,
        &STATE_CHANGES,
        &kamin_style::values::traversal::KEYED_MISSES,
        &COMMIT_STATE_NS,
        &COMMIT_PUBLISH_NS,
        &COMMIT_REUSE_NS,
        &COMMIT_DROP_NS,
        &REBASE_ALL,
        &REBASE_LOCATE_NS,
        &REBASE_COMPARE_NS,
        &REBASE_RETAIN_NS,
        &REBASE_RELEASE_NS,
        &REBASE_RESET_NS,
        &REBASE_TAIL_NS,
        &REBASE_RESET_PARAGRAPHS_NS,
        &REBASE_RESET_PLANS_NS,
        &REBASE_RESET_BANDS_NS,
    ]
}

/// Names of `read`'s counters: the path's, then `not_own_<reason>` for each
/// of `not_own::REASONS`.
pub const NAMES: [&str; PATH + not_own::REASONS.len()] = [
    "values",
    "records",
    "unseen",
    "svg_unpainted",
    "deferred",
    "refused_not_paint",
    "refused_not_own",
    "refused_no_layer",
    "refused_by_layer",
    "refused_shape",
    "refused_rebuilt",
    "refused_plan_state",
    "refused_plan_text",
    "refused_document",
    "plan_clean",
    "plan_patched",
    "plan_restyled",
    "deferred_inline",
    "deferred_decoration",
    "arrived_inline",
    "arrived_decoration",
    "write_ns",
    "restyled_elements",
    "damage_paint",
    "damage_layout",
    "damage_rebox",
    "has_marked",
    "rebox_units",
    "invalidation_ns",
    "probe_ns",
    "rebox_ns",
    "commit_ns",
    "rebuild_ns",
    "pointer_keyed_ns",
    "pointer_hover_ns",
    "probe_index_ns",
    "boxes_ns",
    "mark_ns",
    "state_changes",
    "keyed_misses",
    "commit_state_ns",
    "commit_publish_ns",
    "commit_reuse_ns",
    "commit_drop_ns",
    "rebase_all",
    "rebase_locate_ns",
    "rebase_compare_ns",
    "rebase_retain_ns",
    "rebase_release_ns",
    "rebase_reset_ns",
    "rebase_tail_ns",
    "rebase_reset_paragraphs_ns",
    "rebase_reset_plans_ns",
    "rebase_reset_bands_ns",
    "not_own_root_canvas",
    "not_own_inline",
    "not_own_hidden",
    "not_own_clone",
    "not_own_filter",
    "not_own_transform",
    "not_own_decoration",
    "not_own_band_effect",
    "not_own_band_paint",
    "not_own_band_nested",
    "not_own_band_geometry",
    "not_own_kind",
    "not_own_other",
];
