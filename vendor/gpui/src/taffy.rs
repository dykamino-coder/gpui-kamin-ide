mod grid_item_lines;
// KaminIDE patch: fragmentation growth after grid tracks.
mod grid_fragmentation;
// KaminIDE patch: final flex line metadata for fragmentation.
mod flex_layout;
pub use flex_layout::{FlexItemLayout, FlexLayout, FlexLineLayout};
mod alignment_adapter;
mod measurement;
mod intrinsic;
mod line_baselines;
// KaminIDE patch: read the first actual content baseline from completed layout.
mod content_line;
// KaminIDE patch: the baseline a row gives its single item, from the stored layout output.
mod row_item;
pub use row_item::RowItemBaseline;
mod measured_content;
mod measured_box;
// KaminIDE patch: exact leaves standing in for skipped retained subtrees.
mod exact_leaf;
pub(crate) use exact_leaf::ExactLeaf;
mod box_edges;
// KaminIDE patch: the frame tree survives frames (`retained`).
mod retained;
// KaminIDE patch: equal node styles of a tree share one allocation.
mod style_share;
// KaminIDE patch: boxes laid out with the inputs of the last pass (layout journal).
mod layout_inputs;
mod final_geometry;
// KaminIDE patch: the descendants carrying a box's scrollable overflow (DevTools `why`).
mod overflow_reach;
mod place_in_parent;
mod overflow_contribution;
mod subtree_bounds;
pub use final_geometry::{FinalLayout, LayoutEpoch, LayoutSpace, LayoutTreeId};
pub use measured_box::MeasuredBox;
pub use measured_content::{LineFit, MeasuredContent, MeasuredStaticPosition};
pub use measurement::LayoutMeasurement;

impl TaffyLayoutEngine {
    /// KaminIDE patch: the layout tree and the engine's maps for the engine bench's memory
    /// report (`crate::heap_report`).
    pub(crate) fn heap_report(&self, sink: &mut crate::heap_report::HeapSink) {
        use crate::heap_report::{table, vec};
        self.taffy.heap_report(sink);
        let path = "gpui/layout-engine";
        table::<(LayoutId, Bounds<Pixels>)>(sink, path, self.absolute_layout_bounds.capacity());
        table::<(LayoutId, (f32, f32))>(sink, path, self.absolute_unrounded.capacity());
        table::<(LayoutId, (f32, f32))>(sink, path, self.root_origins.capacity());
        table::<(LayoutId, (f32, f32))>(sink, path, self.placed_origins.capacity());
        table::<LayoutId>(sink, path, self.computed_layouts.capacity());
        vec(sink, path, &self.layout_bounds_scratch_space);
    }
}

#[cfg(test)]
mod root_origin_tests;

#[cfg(test)]
mod native_sizing_tests;

#[cfg(test)]
mod grid_tracks_tests;

#[cfg(test)]
mod node_reserve_tests;

#[cfg(test)]
mod exact_leaf_tests;

#[cfg(test)]
mod retained_tests;

use crate::{
    AbsoluteLength, App, Bounds, DefiniteLength, Edges, GridTemplate, Length, Pixels, Point, Size,
    Style, Window, point, size,
    util::round_to_device_pixel,
};
use gpui_util::collections::{FxHashMap, FxHashSet};
use std::{fmt::Debug, ops::Range};
use taffy::{
    TaffyTree, TraversePartialTree as _,
    geometry::{Point as TaffyPoint, Rect as TaffyRect, Size as TaffySize},
    prelude::{max_content, min_content},
    style::AvailableSpace as TaffyAvailableSpace,
    tree::NodeId,
};

#[cfg(feature = "stacker")]
type StackSafe<T> = stacksafe::StackSafe<T>;
#[cfg(not(feature = "stacker"))]
type StackSafe<T> = T;

/// Actual content geometry includes both physical baseline axes and optional line metadata.
/// Legacy horizontal callback APIs adapt to this contract without synthesizing X baselines.
type MeasureFn = dyn Measure;
type NodeMeasureFn = StackSafe<Box<MeasureFn>>;

/// KaminIDE patch: the measure function of a measured leaf. Every closure of
/// the measured-layout requests is one; a host type may in addition offer a
/// smaller form that gives the same results, which replaces it when the host
/// keeps the leaf's function for later passes (`Window::keep_retained_measures`).
pub trait Measure: 'static {
    /// Content geometry of the leaf for the given constraints.
    fn measure(
        &mut self,
        known: Size<Option<Pixels>>,
        available: Size<AvailableSpace>,
        geometry: MeasuredBox,
        window: &mut Window,
        cx: &mut App,
    ) -> MeasuredContent;

    /// A smaller measure with the same results, if this one holds state that
    /// a later measure does not read.
    fn compacted(&mut self) -> Option<Box<dyn Measure>> {
        None
    }

    /// A kept leaf is claimed for a new pass (`Window::prepare_retained_measures`):
    /// make at request time what its measures of that pass will read.
    fn prepare(&mut self) {}

    /// The measure the leaf's performed layout took (`measured`): what it
    /// keeps of it is the leaf's until the next one (`line_fit`).
    fn performed(&mut self, _measured: &MeasuredContent) {}

    /// The paragraph's line fit in its last performed layout
    /// (`TaffyLayoutEngine::subtree_line_fits`).
    fn line_fit(&self) -> Option<LineFit> {
        None
    }
}

/// KaminIDE patch: a host measure that may give a smaller form of itself
/// (`Window::request_measured_layout_with_measure`): the leaf's function is
/// replaced by it in place, so the request allocates no more than a closure.
pub trait CompactMeasure: 'static {
    /// The smaller form.
    type Compact: CompactMeasure;

    /// Content geometry of the leaf for the given constraints.
    fn measure(
        &mut self,
        known: Size<Option<Pixels>>,
        available: Size<AvailableSpace>,
        geometry: MeasuredBox,
        window: &mut Window,
        cx: &mut App,
    ) -> MeasuredContent;

    /// The smaller form with the same results, if there is one.
    fn compact(&mut self) -> Option<Self::Compact>;

    /// See [`Measure::prepare`].
    fn prepare(&mut self) {}
}

impl<F> Measure for F
where
    F: FnMut(Size<Option<Pixels>>, Size<AvailableSpace>, MeasuredBox, &mut Window, &mut App) -> MeasuredContent
        + 'static,
{
    fn measure(
        &mut self,
        known: Size<Option<Pixels>>,
        available: Size<AvailableSpace>,
        geometry: MeasuredBox,
        window: &mut Window,
        cx: &mut App,
    ) -> MeasuredContent {
        self(known, available, geometry, window, cx)
    }
}

fn node_measure(
    measure: impl FnMut(Size<Option<Pixels>>, Size<AvailableSpace>, MeasuredBox, &mut Window, &mut App) -> MeasuredContent
        + 'static,
) -> NodeMeasureFn {
    boxed_measure(Box::new(measure))
}

fn boxed_measure(measure: Box<MeasureFn>) -> NodeMeasureFn {
    #[cfg(feature = "stacker")]
    let measure = StackSafe::new(measure);
    measure
}

#[derive(Clone)]
struct NodeContext {
    // KaminIDE patch: intrinsic callbacks cannot overwrite performed static rects.
    static_positions: Vec<MeasuredStaticPosition>,
    measure: std::rc::Rc<std::cell::RefCell<NodeMeasureFn>>,
    // KaminIDE patch: boxed slices, not vectors: the room of the capacities
    // holds `performed_size`.
    layout_lines: Option<Box<[Pixels]>>,
    layout_lines_x: Option<Box<[Pixels]>>,
    layout_lines_x_from_right: bool,
    /// KaminIDE patch: index of this keyed leaf in its key's candidate list
    /// (`retained::NO_SLOT` outside it). Lives in the struct's padding.
    key_slot: u32,
    /// KaminIDE patch: the next pass keeps this leaf's measure function
    /// (`TaffyLayoutEngine::keep_measures`). Lives in the struct's padding.
    keep_measure: bool,
    /// KaminIDE patch: this pass measures the leaf with the function an
    /// earlier pass kept (`keep_measures`), not with one of its requests.
    kept: bool,
    /// KaminIDE patch: the kept function laid the leaf out otherwise in this
    /// pass than in the last full layout (`TaffyLayoutEngine::remeasured`).
    remeasured: bool,
    /// KaminIDE patch: the size of the leaf's last full layout.
    performed_size: taffy::Size<f32>,
}

// The retained-tree fields above fill padding: every node of the frame tree has
// a context slot (a dense secondary map), so a larger context costs every node.
const _: () = assert!(
    std::mem::size_of::<NodeContext>() == 10 * std::mem::size_of::<usize>()
        || std::mem::size_of::<usize>() != 8
);

pub struct TaffyLayoutEngine {
    final_geometry: final_geometry::FinalGeometry,
    taffy: TaffyTree<NodeContext>,
    absolute_layout_bounds: FxHashMap<LayoutId, Bounds<Pixels>>,
    /// KaminIDE patch: абсолютная позиция узла в физических точках БЕЗ
    /// округления — из неё считается округление на границе кадра (то же,
    /// что upstream `absolute_outer_origins`, плюс корни/размещения ниже).
    absolute_unrounded: FxHashMap<LayoutId, (f32, f32)>,
    /// KaminIDE patch: абсолютное начало КОРНЯ отдельного дерева (физические
    /// точки, без округления) — см. `set_root_origin`.
    root_origins: FxHashMap<LayoutId, (f32, f32)>,
    /// Paint placement of a subtree, applied before device-pixel rounding.
    placed_origins: FxHashMap<LayoutId, (f32, f32)>,
    computed_layouts: FxHashSet<LayoutId>,
    layout_bounds_scratch_space: Vec<LayoutId>,
    /// KaminIDE patch: the window's frame tree, sized by the frame's elements;
    /// independent subtrees hold only their own nodes.
    frame_tree: bool,
    /// KaminIDE patch: request history that lets the frame tree survive frames.
    retained: retained::Retained,
    /// KaminIDE patch: recent node styles that equal new ones share (`style_share`).
    styles: style_share::StyleShare,
    /// KaminIDE patch: the journal's sink and the inputs of the last pass,
    /// only while the layout journal is on (`layout_inputs`).
    noted: Option<(std::sync::Arc<crate::LayoutInputs>, Box<layout_inputs::Noted>)>,
}

const EXPECT_MESSAGE: &str = "we should avoid taffy layout errors by construction if possible";

/// KaminIDE patch: node count from which a full frame tree grows to the frame's hint.
const RESERVE_FROM_NODES: usize = 4096;

impl TaffyLayoutEngine {
    pub fn new() -> Self {
        Self {
            frame_tree: true,
            ..Self::with_capacity(16)
        }
    }

    /// KaminIDE patch: retained probes are often tiny; reserve only actual nodes.
    pub(crate) fn new_for_subtree() -> Self {
        Self::with_capacity(0)
    }

    fn with_capacity(capacity: usize) -> Self {
        let mut taffy = TaffyTree::with_capacity(capacity);
        // KaminIDE patch: округление считаем сами (см. `layout_bounds`).
        // Штатное округляет позицию КАЖДОГО узла отдельно относительно
        // родителя, поэтому на дробном масштабе дисплея одна и та же длина
        // (6 точек = 7.5 физических) округлялась вверх на каждом уровне, и
        // ошибка копилась вглубь вложенности: на 11 уровнях блок уезжал на
        // 5 физических точек против браузера (поймано сравнением с Chrome).
        taffy.disable_rounding();
        TaffyLayoutEngine {
            final_geometry: final_geometry::FinalGeometry::default(),
            taffy,
            absolute_layout_bounds: FxHashMap::default(),
            absolute_unrounded: FxHashMap::default(),
            root_origins: FxHashMap::default(),
            placed_origins: FxHashMap::default(),
            computed_layouts: FxHashSet::default(),
            layout_bounds_scratch_space: Vec::new(),
            frame_tree: false,
            retained: retained::Retained::default(),
            styles: Default::default(),
            noted: None,
        }
    }

    /// KaminIDE patch: before a node insertion that would grow the full node storage,
    /// grow it once to the frame's element count (`expected`, a hint read only then)
    /// instead of doubling: on a first frame of 10^5 elements doubling copied the
    /// 2 KiB nodes about twice and held the old and new storage together.
    /// Trees below `RESERVE_FROM_NODES` keep doubling: the element count exceeds
    /// the node count, and on a small page the larger buffer raised the peak
    /// working set (p06: 141 -> 153 MB) while doubling there copies under 9 MB.
    pub(crate) fn reserve_nodes_when_full(&mut self, expected: impl FnOnce() -> usize) {
        if self.frame_tree
            && self.taffy.node_storage_full()
            && self.taffy.total_node_count() >= RESERVE_FROM_NODES
        {
            self.taffy.reserve_nodes(expected());
        }
    }

    /// KaminIDE patch: the calculations the tree's registry holds (`retire` bounds them).
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn calc_entries(&self) -> usize {
        self.taffy.calc_entries()
    }

    pub fn clear(&mut self) {
        if let Some((sink, noted)) = &mut self.noted {
            sink.add(noted.pass(&self.taffy));
        }
        self.final_geometry = final_geometry::FinalGeometry::default();
        if self.frame_tree {
            // The kept tree keeps its calc registry, so the sharing candidates stay valid.
            self.retire();
        } else {
            self.taffy.clear();
            self.styles.clear();
        }
        self.absolute_unrounded.clear();
        self.absolute_layout_bounds.clear();
        self.root_origins.clear();
        self.placed_origins.clear();
        self.computed_layouts.clear();
    }

    /// KaminIDE patch: поставить корень отдельного дерева (`layout_as_root`)
    /// на ДРОБНОЕ абсолютное место окна. Края его потомков тогда округляются
    /// на абсолютной координате — так же, как в основном дереве, — а не от
    /// целого начала корня: атом строки (`kamin-html` `lines.rs`) иначе
    /// расходился на точку с тем же атомом в гибком ряду
    /// (`flexbox-justify-content-horiz-004-ref`, `grid-inline-items-001`).
    /// Возвращаемые границы — абсолютные: смещение элемента ставить нулём.
    pub fn set_root_origin(&mut self, id: LayoutId, origin: Point<Pixels>, scale_factor: f32) {
        self.root_origins
            .insert(id, (origin.x.0 * scale_factor, origin.y.0 * scale_factor));
        self.invalidate_placement(id);
    }

    /// Move an already laid out subtree without changing its containing block
    /// or recomputing its size. Descendants round at their final paint position.
    pub fn set_placed_origin(&mut self, id: LayoutId, origin: Point<Pixels>, scale_factor: f32) {
        self.placed_origins
            .insert(id, (origin.x.0 * scale_factor, origin.y.0 * scale_factor));
        self.invalidate_placement(id);
    }

    fn invalidate_placement(&mut self, id: LayoutId) {
        let mut stack = smallvec::SmallVec::<[LayoutId; 64]>::new();
        stack.push(id);
        while let Some(id) = stack.pop() {
            self.absolute_layout_bounds.remove(&id);
            self.absolute_unrounded.remove(&id);
            stack.extend(
                self.taffy
                    .children(id.into())
                    .expect(EXPECT_MESSAGE)
                    .into_iter()
                    .map(Into::into),
            );
        }
    }

    pub fn request_layout(
        &mut self,
        style: &Style,
        rem_size: Pixels,
        scale_factor: f32,
        children: &[LayoutId],
    ) -> LayoutId {
        self.request_layout_from(style, None, rem_size, scale_factor, children)
    }

    /// KaminIDE patch: `request_layout` for a node whose `style` is `refinement` applied to the
    /// default style alone: the taffy style converted for an earlier request with the same
    /// refinement allocation is reused (`style_share`).
    pub fn request_layout_refined(
        &mut self,
        style: &Style,
        refinement: &std::rc::Rc<crate::StyleRefinement>,
        rem_size: Pixels,
        scale_factor: f32,
        children: &[LayoutId],
    ) -> LayoutId {
        self.request_layout_from(style, Some(refinement), rem_size, scale_factor, children)
    }

    fn request_layout_from(
        &mut self,
        style: &Style,
        refinement: Option<&std::rc::Rc<crate::StyleRefinement>>,
        rem_size: Pixels,
        scale_factor: f32,
        children: &[LayoutId],
    ) -> LayoutId {
        // KaminIDE: `calc()` pairs of this style belong to this tree (`kamin_calc`).
        let convert = |taffy: &TaffyTree<NodeContext>| {
            let _calc = taffy.calc_scope();
            style.to_taffy(rem_size, scale_factor)
        };
        let taffy_style = match refinement {
            Some(refinement) => {
                let taffy = &self.taffy;
                self.styles
                    .share_refinement(refinement, rem_size, scale_factor, || convert(taffy))
            }
            None => {
                let taffy_style = convert(&self.taffy);
                self.styles.share(taffy_style)
            }
        };
        crate::frame_perf::LAYOUT_NODES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);

        // KaminIDE patch: a node with the inputs of a previous one keeps it.
        let claimed = if children.is_empty() {
            self.claim_leaf(&taffy_style)
        } else {
            self.claim_parent(&taffy_style, children)
        };
        if let Some(id) = claimed {
            return id;
        }
        let id = if let Some(node) = self.recycle(false) {
            self.taffy
                .reset_node(node, taffy_style, LayoutId::to_taffy_slice(children), None)
                .expect(EXPECT_MESSAGE);
            LayoutId(node)
        } else if children.is_empty() {
            self.taffy
                .new_leaf(taffy_style)
                .expect(EXPECT_MESSAGE)
                .into()
        } else {
            self.taffy
                // This is safe because LayoutId is repr(transparent) to taffy::tree::NodeId.
                .new_with_children(taffy_style, LayoutId::to_taffy_slice(children))
                .expect(EXPECT_MESSAGE)
                .into()
        };
        self.created(id, None)
    }

    /// KaminIDE patch: the layout key of the next measured leaf request: it
    /// must cover everything the leaf's measure function reads (`retained`).
    pub fn set_next_layout_key(&mut self, key: u64) {
        if self.retained.keys_enabled {
            self.retained.next_key = Some(key);
        }
    }

    /// KaminIDE patch: whether layout keys are honoured; returns the previous value.
    pub fn set_layout_keys(&mut self, enabled: bool) -> bool {
        std::mem::replace(&mut self.retained.keys_enabled, enabled && self.frame_tree)
    }

    /// KaminIDE patch: drop the tree and its history (a discarded pass).
    pub fn discard(&mut self) {
        self.clear();
        self.forget();
        self.taffy.clear();
        self.styles.clear();
    }

    pub fn request_measured_layout(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        mut measure: impl FnMut(
            Size<Option<Pixels>>,
            Size<AvailableSpace>,
            &mut Window,
            &mut App,
        ) -> Size<Pixels>
        + 'static,
    ) -> LayoutId {
        self.request_measured_layout_with_baseline(
            style,
            rem_size,
            scale_factor,
            move |known, available, window, cx| (measure(known, available, window, cx), None),
        )
    }

    /// То же, но замер отдаёт ещё и первую базовую линию содержимого.
    pub fn request_measured_layout_with_baseline(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        mut measure: impl FnMut(
            Size<Option<Pixels>>,
            Size<AvailableSpace>,
            &mut Window,
            &mut App,
        ) -> (Size<Pixels>, Option<Pixels>)
        + 'static,
    ) -> LayoutId {
        self.request_measured_layout_with_baselines(
            style,
            rem_size,
            scale_factor,
            move |known, available, window, cx| {
                let (size, first) = measure(known, available, window, cx);
                (size, first, None)
            },
        )
    }

    /// Treats any `auto` dimension of the given node's style as filling `size`.
    ///
    /// This is applied to window roots before layout so they behave like the
    /// root element on the web, which stretches to fill the initial containing
    /// block (the viewport) unless given an explicit size. Explicitly styled
    /// dimensions are preserved.
    pub fn stretch_auto_size_to_fill(
        &mut self,
        id: LayoutId,
        size: Size<Pixels>,
        scale_factor: f32,
    ) {
        // KaminIDE patch: a served root (`crate::solved`) has its geometry.
        if id.stub_index().is_some() {
            return;
        }
        let style = self.taffy.style(id.0).expect(EXPECT_MESSAGE);
        let stretch_width = style.size.width.is_auto();
        let stretch_height = style.size.height.is_auto();
        if !stretch_width && !stretch_height {
            return;
        }
        let mut style = style.clone();
        self.keep_requested_style(id.0);
        if stretch_width {
            style.size.width =
                taffy::style::Dimension::length(round_to_device_pixel(size.width.0, scale_factor));
        }
        if stretch_height {
            style.size.height =
                taffy::style::Dimension::length(round_to_device_pixel(size.height.0, scale_factor));
        }
        self.taffy.set_style(id.0, style).expect(EXPECT_MESSAGE);
    }

    // Used to understand performance
    #[allow(dead_code)]
    fn count_all_children(&self, parent: LayoutId) -> anyhow::Result<u32> {
        let mut count = 0;

        for child in self.taffy.children(parent.0)? {
            // Count this child.
            count += 1;

            // Count all of this child's children.
            count += self.count_all_children(LayoutId(child))?
        }

        Ok(count)
    }

    // Used to understand performance
    #[allow(dead_code)]
    fn max_depth(&self, depth: u32, parent: LayoutId) -> anyhow::Result<u32> {
        println!(
            "{parent:?} at depth {depth} has {} children",
            self.taffy.child_count(parent.0)
        );

        let mut max_child_depth = 0;

        for child in self.taffy.children(parent.0)? {
            max_child_depth = std::cmp::max(max_child_depth, self.max_depth(0, LayoutId(child))?);
        }

        Ok(depth + 1 + max_child_depth)
    }

    // Used to understand performance
    #[allow(dead_code)]
    fn get_edges(&self, parent: LayoutId) -> anyhow::Result<Vec<(LayoutId, LayoutId)>> {
        let mut edges = Vec::new();

        for child in self.taffy.children(parent.0)? {
            edges.push((parent, LayoutId(child)));

            edges.extend(self.get_edges(LayoutId(child))?);
        }

        Ok(edges)
    }

    /// KaminIDE patch: то же, но замер отдаёт ПЕРВУЮ и ПОСЛЕДНЮЮ базовые
    /// линии содержимого (`last baseline`, css-align-3 §9.1).
    pub fn request_measured_layout_with_baselines(
        &mut self,
        style: Style,
        rem_size: Pixels,
        scale_factor: f32,
        mut measure: impl FnMut(
            Size<Option<Pixels>>,
            Size<AvailableSpace>,
            &mut Window,
            &mut App,
        ) -> (Size<Pixels>, Option<Pixels>, Option<Pixels>)
        + 'static,
    ) -> LayoutId {
        self.request_measured_layout_with_line_data(style, rem_size, scale_factor, move |known, available, window, cx| {
            let (size, first, last) = measure(known, available, window, cx);
            (size, first, last, None)
        })
    }

    #[cfg_attr(feature = "stacker", stacksafe::stacksafe)]
    // KaminIDE patch: счётчики раскладки (`frame_perf`) — по ним видно, что
    // кадр дорог не рисованием, а числом узлов и замеров.
    pub fn compute_layout(
        &mut self,
        id: LayoutId,
        available_space: Size<AvailableSpace>,
        window: &mut Window,
        cx: &mut App,
    ) {
        crate::frame_perf::LAYOUT_RUNS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        crate::solved::count(|work| work.layouts += 1);
        if self.frame_tree && !self.computed_layouts.contains(&id) {
            let sink = &cx.instrumentation().layout_inputs;
            if sink.enabled() {
                let sink = sink.clone();
                let (_, noted) = self.noted.get_or_insert_with(|| (sink, Box::default()));
                noted.roots.push(id.into());
            }
        }
        if !self.computed_layouts.insert(id) {
            let stack = &mut self.layout_bounds_scratch_space;
            stack.push(id);
            while let Some(id) = stack.pop() {
                self.absolute_layout_bounds.remove(&id);
                self.absolute_unrounded.remove(&id);
                stack.extend(
                    self.taffy
                        .children(id.into())
                        .expect(EXPECT_MESSAGE)
                        .into_iter()
                        .map(LayoutId::from),
                );
            }
        }

        let scale_factor = window.scale_factor();

        let transform = |v: AvailableSpace| match v {
            AvailableSpace::Definite(pixels) => {
                AvailableSpace::Definite(Pixels(pixels.0 * scale_factor))
            }
            AvailableSpace::MinContent => AvailableSpace::MinContent,
            AvailableSpace::MaxContent => AvailableSpace::MaxContent,
        };
        self.begin_geometry(id);
        let logical_space = available_space;
        let available_space = size(
            transform(available_space.width),
            transform(available_space.height),
        );

        let _taffy_started = std::time::Instant::now();
        self.taffy.set_layout_observer(crate::dirty_sources::trace::enabled().then_some(|event| {
            crate::dirty_sources::trace::push_with(event.kind, std::panic::Location::caller(), || format!("{event:?}"));
        }));
        self.taffy
            .compute_layout_with_measure(
                id.into(),
                available_space.into(),
                |inputs, _id, node_context, style| {
                    measurement::leaf(inputs, node_context, style, scale_factor, window, cx)
                },
            )
            .expect(EXPECT_MESSAGE);
        self.finish_geometry(id, logical_space, scale_factor);
        crate::frame_perf::TAFFY_US.fetch_add(
            _taffy_started.elapsed().as_micros() as u32,
            std::sync::atomic::Ordering::Relaxed,
        );
    }

    /// KaminIDE patch: размер узла БЕЗ округления к физической точке.
    ///
    /// `layout_bounds` округляет края на абсолютной координате — для краски
    /// это верно, а для арифметики полос обтекания (`crates/html/src/
    /// band_flow.rs`) нет: десять флоатов по `0.87em` в контейнере `8.7em`
    /// после округления каждого не влезают в строку (`units-005`).
    pub fn layout_size_unrounded(&self, id: LayoutId, scale_factor: f32) -> Size<Pixels> {
        let layout = self.taffy.layout(id.into()).expect(EXPECT_MESSAGE);
        size(
            Pixels(layout.size.width / scale_factor),
            Pixels(layout.size.height / scale_factor),
        )
    }

    /// KaminIDE patch: the bars (horizontal, vertical) the last layout gave a node whose
    /// bars layout decides (`KaminScrollbars`); `None` for any other node.
    pub fn layout_scrollbars(&self, id: LayoutId) -> Option<[bool; 2]> {
        let style = self.taffy.style(id.into()).ok()?;
        let scroll = |overflow| overflow == taffy::style::Overflow::Scroll;
        style
            .kamin_scrollbars
            .decides()
            .then(|| [scroll(style.overflow.x), scroll(style.overflow.y)])
    }

    /// KaminIDE patch: протяжённость СОДЕРЖИМОГО узла (taffy `scrollable_overflow_rect`,
    /// видимое переполнение потомков) без округления к физической точке.
    pub fn layout_content_size_unrounded(&self, id: LayoutId, scale_factor: f32) -> Size<Pixels> {
        let layout = self.taffy.layout(id.into()).expect(EXPECT_MESSAGE);
        // From the border edge where scrolling starts: taffy's rectangle is physical,
        // from the padding corner; a reversed axis starts at the far edge.
        let (r, border) = (layout.scrollable_overflow_rect, layout.border);
        let reversed = r.is_reversed();
        let width = if reversed.x { layout.size.width - border.left - r.left() } else { border.left + r.right() };
        let height = if reversed.y { layout.size.height - border.top - r.top() } else { border.top + r.bottom() };
        size(Pixels(width / scale_factor), Pixels(height / scale_factor))
    }

    /// KaminIDE patch: размер узла и его смещение от родителя БЕЗ округления
    /// к точке устройства. Строке нужны точные размеры атомов: округлённые
    /// края дают +0.4px на атом при масштабе 1.25, и ряд атомов ровно в
    /// ширину строки переставал в неё влезать.
    pub fn layout_exact(&self, id: LayoutId, scale_factor: f32) -> (Point<Pixels>, Size<Pixels>) {
        let layout = self.taffy.layout(id.into()).expect(EXPECT_MESSAGE);
        let [x, y] = self.place_in_parent(id, layout);
        (
            point(Pixels(x / scale_factor), Pixels(y / scale_factor)),
            size(
                Pixels(layout.size.width / scale_factor),
                Pixels(layout.size.height / scale_factor),
            ),
        )
    }

    /// KaminIDE patch: cap the margin-box inline size of the `index`-th child
    /// of `parent` (logical pixels). Used by shrink-to-fit sizing of atomic
    /// inlines (CSS 2.1 §10.3.9): the line knows the containing block width
    /// only after the atom was measured at max-content.
    pub fn cap_child_outer_width(
        &mut self,
        parent: LayoutId,
        index: usize,
        width: Pixels,
        scale_factor: f32,
    ) -> bool {
        if let Ok(child) = self.taffy.child_at_index(parent.into(), index) {
            self.keep_requested_style(child);
        }
        cap_child_outer_width(&mut self.taffy, parent.into(), index, width.0 * scale_factor)
    }

    /// KaminIDE patch: абсолютное начало узла БЕЗ округления к физической
    /// точке. Хост полос (`band_flow.rs`) кладёт детей отдельным деревом от
    /// своего начала; от округлённого начала их края округлялись бы второй
    /// раз и уезжали на точку от соседей в основном дереве
    /// (`float-nowrap-hyphen-rewind-1-ref2`: текст на 1 px левее и выше).
    pub fn layout_origin_unrounded(&mut self, id: LayoutId, scale_factor: f32) -> Point<Pixels> {
        let _ = self.layout_bounds(id, scale_factor);
        let (ax, ay) = self
            .absolute_unrounded
            .get(&id)
            .copied()
            .unwrap_or((0.0, 0.0));
        point(Pixels(ax / scale_factor), Pixels(ay / scale_factor))
    }

    /// KaminIDE patch: точный полуоткрытый охват линий элемента по физической оси `axis`.
    /// Индексы начинаются с 1 и учитывают ведущие неявные дорожки.
    /// `None` означает отсутствие завершённого размещения в родительской сетке.
    pub fn grid_item_lines(&self, child: LayoutId, axis: crate::Axis) -> Option<(u16, u16)> {
        self.parent_in_pass(child.into())?;
        grid_item_lines::grid_item_lines(&self.taffy, child.into(), axis)
    }

    /// KaminIDE patch: parent identity for joining completed layout metadata.
    pub fn parent_layout_id(&self, child: LayoutId) -> Option<LayoutId> {
        self.parent_in_pass(child.into()).map(Into::into)
    }

    /// KaminIDE patch: дорожки РОДИТЕЛЯ-сетки узла `child` — `(начало
    /// рамочного бокса родителя без округления, дорожки по x, дорожки по y)`,
    /// дорожки — `(начало, конец)` в логических точках от рамочного бокса
    /// (`DetailedGridTracksInfo::positions`: с учётом рамки, паддинга, `gap`,
    /// выравнивания содержимого и схлопнутых дорожек). Линейкам промежутков
    /// (css-gaps-1 §gap-grid) нужна именно коллекция дорожек, как у Blink
    /// `BuildGridTrackGapData`; `None` — родитель не сетка.
    #[allow(clippy::type_complexity)]
    pub fn parent_grid_tracks(
        &mut self,
        child: LayoutId,
        scale_factor: f32,
    ) -> Option<((f32, f32), Vec<(f32, f32)>, Vec<(f32, f32)>)> {
        let parent = self.parent_in_pass(child.0)?;
        self.grid_tracks(parent.into(), scale_factor)
    }

    /// KaminIDE patch: готовые дорожки самой сетки, в том числе без элементов.
    #[allow(clippy::type_complexity)]
    pub fn grid_tracks(
        &mut self,
        grid: LayoutId,
        scale_factor: f32,
    ) -> Option<((f32, f32), Vec<(f32, f32)>, Vec<(f32, f32)>)> {
        let parent = grid.0;
        self.taffy.computed_layout_output(parent).ok()??;
        let taffy::DetailedLayoutInfo::Grid(info) = self.taffy.detailed_layout_info(parent) else {
            return None;
        };
        let lines = |v: &Vec<taffy::Line<f32>>| -> Vec<(f32, f32)> {
            v.iter()
                .map(|l| (l.start / scale_factor, l.end / scale_factor))
                .collect()
        };
        let (cols, rows) = (lines(&info.columns.positions), lines(&info.rows.positions));
        let _ = self.layout_bounds(parent.into(), scale_factor);
        let (ax, ay) = self
            .absolute_unrounded
            .get(&parent.into())
            .copied()
            .unwrap_or((0.0, 0.0));
        Some(((ax / scale_factor, ay / scale_factor), cols, rows))
    }

    // Pixel snapping
    //
    // Painting primitives at non-integer pixel coordinates produces blurry
    // output. Pixel snapping converts layout coordinates into integer
    // device-pixel coordinates so painted edges land exactly on physical
    // pixel boundaries.
    //
    // Non-integer coordinates can arise for several reasons, including:
    //   - flex distribution, percentages, centering, and text measurement
    //     can produce fractional element sizes and positions;
    //   - at fractional scale factors (for example 125% or 150%), integer
    //     logical-pixel values can map to non-integer device-pixel values.
    //
    // We pixel-snap by rounding in device-pixel space, after multiplying
    // by `scale_factor`, so that snapping targets physical pixels. Bounds
    // are divided by `scale_factor` before being returned to GPUI.
    //
    // Midpoints are rounded toward zero. This is a stylistic choice: a
    // 1-logical-pixel line at 150% scale should render as 1 dp rather than
    // 2 dp.
    //
    // Pixel snapping is done in two phases:
    //
    //  1. Pre-layout metric snapping. Before Taffy computes layout, all
    //     authored absolute lengths are rounded in `to_taffy`. This
    //     includes borders, padding, gaps, and explicit sizes.
    //     Custom-measured leaf nodes have their measured sizes rounded up
    //     to integer device-pixel lengths.
    //
    //  2. Post-layout edge snapping. After Taffy resolves the tree, layout
    //     relationships such as flex shares, grid tracks, percentages, and
    //     centering can produce new fractional edge positions. Boxes now
    //     have edges in absolute coordinates, and snapping must decide
    //     where those edges land on the device-pixel grid.
    //
    // Ideally, post-layout snapping would satisfy:
    //
    //  - Edge closure. Two raw layout edges at the same absolute position
    //    should snap to the same pixel column.
    //  - Translation stability. A component's internal geometry should not
    //    change when it moves to a new absolute position.
    //
    // These goals are in tension because rounding is not associative.
    // The simple local schemes make different tradeoffs:
    //
    //  - Absolute edge rounding gives each window coordinate one answer,
    //    so coincident edges always close globally. But a span's snapped
    //    length is `round(far) - round(near)`, which may change by 1 dp
    //    as its absolute origin moves.
    //
    //  - Parent-relative edge rounding rounds each child inside its
    //    parent's coordinate space. This guarantees translation stability,
    //    but a shared edge reached through different parents can
    //    accumulate different rounding, causing non-closure between
    //    cousins.
    //
    //  - Length rounding rounds each width, height, and thickness
    //    independently and then places boxes from those rounded lengths.
    //    Sizes stay stable under translation, but neighboring boxes derive
    //    their shared boundary from different sources, so closure is not
    //    guaranteed.
    //
    // We apply absolute edge rounding for each element's outer box in
    // post-layout rounding to preserve closure. Border and padding widths
    // are not touched by post-layout rounding; they keep their pre-layout
    // rounded value so that they remain stable under translation.
    //
    // This gives both closure and translation stability in the case that
    // all local metrics are integer device-pixel lengths. Pre-layout
    // rounding covers that in most cases. The exception is metrics
    // resolved by layout relationships, such as percentages. Outer box
    // edges will still close globally, and painted border widths are still
    // snapped independently, but the raw content-box origin can carry a
    // 1dp residual into descendants.

    pub fn layout_bounds(&mut self, id: LayoutId, scale_factor: f32) -> Bounds<Pixels> {
        if let Some(layout) = self.absolute_layout_bounds.get(&id).cloned() {
            return layout;
        }

        let layout = *self.taffy.layout(id.into()).expect(EXPECT_MESSAGE);

        // KaminIDE patch: округление к целой физической точке делается на
        // АБСОЛЮТНОЙ координате, а не на смещении относительно родителя.
        // Так каждый край попадает туда же, куда его ставит браузер, и
        // ошибка не копится по глубине. Размер считается как разность
        // округлённых краёв — иначе соседние блоки расходились бы щелью.
        let (parent_x, parent_y) = match self.parent_in_pass(id.0) {
            Some(parent_id) => {
                let _ = self.layout_bounds(parent_id.into(), scale_factor);
                let (px, py) = self
                    .absolute_unrounded
                    .get(&parent_id.into())
                    .copied()
                    .unwrap_or((0.0, 0.0));
                // KaminIDE patch: content of a `vertical-align: baseline`
                // table cell sits lower than its box (taffy `content_shift`).
                (px, py + self.taffy.content_shift(parent_id))
            }
            // KaminIDE patch: корень с заданным местом (`set_root_origin`).
            None => self.root_origins.get(&id).copied().unwrap_or((0.0, 0.0)),
        };
        let (ax, ay) = self
            .placed_origins
            .get(&id)
            .copied()
            .unwrap_or_else(|| {
                let [x, y] = self.place_in_parent(id, &layout);
                (parent_x + x, parent_y + y)
            });
        self.absolute_unrounded.insert(id, (ax, ay));

        let bounds = rounded_bounds(ax, ay, layout.size.width, layout.size.height, scale_factor);
        self.absolute_layout_bounds.insert(id, bounds);
        bounds
    }

    /// KaminIDE patch: every node of the subtree `root` with its solved
    /// geometry, for a recording window (`crate::solved`).
    pub(crate) fn solved_subtree(&self, root: LayoutId, f: &mut dyn FnMut(LayoutId, crate::solved::SolvedNode)) {
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            let layout = self.taffy.layout(id.into()).expect(EXPECT_MESSAGE);
            f(id, crate::solved::SolvedNode {
                location: self.place_in_parent(id, layout),
                size: [layout.size.width, layout.size.height],
                shift: self.taffy.content_shift(id.into()),
            });
            stack.extend(self.taffy.children_slice(id.into()).iter().map(|&c| LayoutId::from(c)));
        }
    }
}

/// A unique identifier for a layout node, generated when requesting a layout from Taffy
#[derive(Copy, Clone, Eq, PartialEq, Debug)]
#[repr(transparent)]
pub struct LayoutId(NodeId);

impl LayoutId {
    fn to_taffy_slice(node_ids: &[Self]) -> &[taffy::NodeId] {
        // SAFETY: LayoutId is repr(transparent) to taffy::tree::NodeId.
        unsafe { std::mem::transmute::<&[LayoutId], &[taffy::NodeId]>(node_ids) }
    }

    /// KaminIDE patch: the high word of a serving window's stub (`crate::solved`).
    /// As a Taffy key its version never matches a node, so a stub that reached a
    /// Taffy tree would panic there instead of naming another node.
    const STUB: u64 = 0xffff_fff0 << 32;

    /// KaminIDE patch: the stub `index` of a serving window.
    pub(crate) fn stub(index: u32) -> Self {
        LayoutId(NodeId::from(Self::STUB | u64::from(index)))
    }

    /// KaminIDE patch: the stub index, if this is a serving window's stub.
    pub(crate) fn stub_index(self) -> Option<u32> {
        let raw = u64::from(self.0);
        (raw & !0xffff_ffff == Self::STUB).then_some(raw as u32)
    }
}

/// KaminIDE patch: the window bounds of a box at unrounded absolute place
/// (`ax`, `ay`) of size (`w`, `h`), physical pixels: edges rounded on the
/// absolute coordinate, the size the difference of the rounded edges (see
/// `TaffyLayoutEngine::layout_bounds`; a serving window rounds the same way).
pub(crate) fn rounded_bounds(ax: f32, ay: f32, w: f32, h: f32, scale_factor: f32) -> Bounds<Pixels> {
    let (rx, ry) = (ax.round(), ay.round());
    Bounds {
        origin: point(Pixels(rx / scale_factor), Pixels(ry / scale_factor)),
        size: size(
            Pixels(((ax + w).round() - rx) / scale_factor),
            Pixels(((ay + h).round() - ry) / scale_factor),
        ),
    }
}

impl std::hash::Hash for LayoutId {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        u64::from(self.0).hash(state);
    }
}

impl From<NodeId> for LayoutId {
    fn from(node_id: NodeId) -> Self {
        Self(node_id)
    }
}

impl From<LayoutId> for NodeId {
    fn from(layout_id: LayoutId) -> NodeId {
        layout_id.0
    }
}

/// KaminIDE patch: see [`TaffyLayoutEngine::cap_child_outer_width`]. `outer` is
/// in native (device) units. Only absolute margins, borders and paddings are
/// subtracted; the caller never caps a box whose edges are percentages.
fn cap_child_outer_width(
    tree: &mut TaffyTree<NodeContext>,
    parent: NodeId,
    index: usize,
    outer: f32,
) -> bool {
    use taffy::style::{ExpandedLengthPercentage, ExpandedLengthPercentageAuto};
    let Ok(child) = tree.child_at_index(parent, index) else {
        return false;
    };
    let Ok(style) = tree.style(child) else {
        return false;
    };
    let mut style = style.clone();
    let lpa = |l: taffy::LengthPercentageAuto| match l.expand() {
        ExpandedLengthPercentageAuto::Length(v) => v,
        _ => 0.0,
    };
    let lp = |l: taffy::LengthPercentage| match l.expand() {
        ExpandedLengthPercentage::Length(v) => v,
        _ => 0.0,
    };
    let mut inner = outer - lpa(style.margin.left) - lpa(style.margin.right);
    if style.box_sizing == taffy::BoxSizing::ContentBox {
        inner -= lp(style.padding.left)
            + lp(style.padding.right)
            + lp(style.border.left)
            + lp(style.border.right);
    }
    style.max_size.width = taffy::LengthPercentageAuto::length(inner.max(0.0));
    tree.set_style(child, style).is_ok()
}

trait ToTaffy<Output> {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> Output;
}

impl ToTaffy<taffy::style::Style> for Style {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> taffy::style::Style {
        use taffy::style_helpers::{fr, length, minmax, repeat};

        fn to_grid_line(
            placement: &Range<crate::GridPlacement>,
        ) -> taffy::Line<taffy::GridPlacement> {
            taffy::Line {
                start: placement.start.into(),
                end: placement.end.into(),
            }
        }

        /// KaminIDE patch: одна дорожка нашего типа → дорожка taffy.
        ///
        /// `minmax` вложенный: сам taffy разделяет «что можно ставить в
        /// minmax» и «что можно ставить дорожкой», поэтому пара сводится к
        /// своим граням по отдельности.
        fn to_grid_track<T: taffy::style::CheapCloneStr>(
            track: &crate::GridTrack,
            scale_factor: f32,
        ) -> taffy::GridTemplateComponent<T> {
            use crate::GridTrack as G;
            use taffy::style_helpers::{auto, fr, length, max_content, min_content, minmax};
            // Масштаб дисплея обязателен: остальные длины проходят через
            // `to_taffy` и умножаются там, а дорожки шли мимо — колонки
            // расходились с браузером на дробном DPI.
            // KaminIDE patch: a calc or math track size, through the tree's
            // calc registry like any other `<length-percentage>`.
            let lp = move |l: &DefiniteLength| -> taffy::style::LengthPercentage {
                l.to_taffy(Pixels::ZERO, scale_factor)
            };
            let side = move |t: &G| -> taffy::MinTrackSizingFunction {
                match t {
                    G::Pixels(px) => length(f32::from(*px) * scale_factor),
                    // KaminIDE patch: процент от ширины сетки.
                    G::Percent(p) => taffy::style_helpers::percent(*p),
                    G::Length(l) => lp(l).into(),
                    G::Fraction(_) | G::Auto | G::FitContentPx(_) | G::FitContentPercent(_) => {
                        auto()
                    }
                    G::MinContent => min_content(),
                    G::MaxContent => max_content(),
                    // Вложенный `minmax` сводится к своим граням по отдельности.
                    G::MinMax(pair) => match &pair.0 {
                        G::Pixels(px) => length(f32::from(*px) * scale_factor),
                        G::Percent(p) => taffy::style_helpers::percent(*p),
                        G::Length(l) => lp(l).into(),
                        G::MinContent => min_content(),
                        G::MaxContent => max_content(),
                        _ => auto(),
                    },
                    // Повтор гранью быть не может: он раскрывается выше.
                    G::AutoRepeat { .. } => auto(),
                }
            };
            let side_max = move |t: &G| -> taffy::MaxTrackSizingFunction {
                match t {
                    G::Pixels(px) => length(f32::from(*px) * scale_factor),
                    // KaminIDE patch: процент от ширины сетки.
                    G::Percent(p) => taffy::style_helpers::percent(*p),
                    G::Length(l) => lp(l).into(),
                    G::Fraction(f) => fr(*f),
                    G::Auto => auto(),
                    G::MinContent => min_content(),
                    G::MaxContent => max_content(),
                    G::FitContentPx(px) => {
                        taffy::MaxTrackSizingFunction::fit_content_px(f32::from(*px) * scale_factor)
                    }
                    G::FitContentPercent(p) => taffy::MaxTrackSizingFunction::fit_content_percent(*p),
                    G::MinMax(pair) => match &pair.1 {
                        G::Pixels(px) => length(f32::from(*px) * scale_factor),
                        G::Percent(p) => taffy::style_helpers::percent(*p),
                        G::Length(l) => lp(l).into(),
                        G::FitContentPx(px) => taffy::MaxTrackSizingFunction::fit_content_px(
                            f32::from(*px) * scale_factor,
                        ),
                        G::FitContentPercent(p) => {
                            taffy::MaxTrackSizingFunction::fit_content_percent(*p)
                        }
                        G::Fraction(f) => fr(*f),
                        G::MinContent => min_content(),
                        G::MaxContent => max_content(),
                        _ => auto(),
                    },
                    G::AutoRepeat { .. } => auto(),
                }
            };
            match track {
                // Повтор отдаётся раскладке своим видом: она сама считает,
                // сколько дорожек влезет, и схлопывает пустые при `auto-fit`.
                crate::GridTrack::AutoRepeat { fit, tracks } => {
                    let count = if *fit {
                        taffy::style::RepetitionCount::AutoFit
                    } else {
                        taffy::style::RepetitionCount::AutoFill
                    };
                    let inner: Vec<taffy::TrackSizingFunction> = tracks
                        .iter()
                        .map(|t| taffy::TrackSizingFunction {
                            min: side(t),
                            max: side_max(t),
                        })
                        .collect();
                    taffy::style_helpers::repeat(count, inner)
                }
                crate::GridTrack::MinMax(pair) => {
                    taffy::GridTemplateComponent::Single(minmax(side(&pair.0), side_max(&pair.1)))
                }
                other => taffy::GridTemplateComponent::Single(minmax(side(other), side_max(other))),
            }
        }

        /// KaminIDE patch: неявная дорожка. Тип у неё другой, чем у
        /// перечисленных: taffy не допускает `repeat()` там, где дорожка
        /// повторяется сама по себе.
        fn to_auto_track(
            track: &Option<crate::GridTrack>,
            scale_factor: f32,
        ) -> Vec<taffy::TrackSizingFunction> {
            let Some(track) = track else {
                return Default::default();
            };
            match to_grid_track::<String>(track, scale_factor) {
                taffy::GridTemplateComponent::Single(one) => vec![one],
                _ => Default::default(),
            }
        }

        fn to_grid_repeat<T: taffy::style::CheapCloneStr>(
            unit: &Option<GridTemplate>,
        ) -> Vec<taffy::GridTemplateComponent<T>> {
            unit.map(|template| {
                match template.min_size {
                    // grid-template-*: repeat(<number>, minmax(0, 1fr));
                    crate::GridTemplateMinSize::Zero => {
                        vec![repeat(
                            template.repeat,
                            vec![minmax(length(0.0_f32), fr(1.0_f32))],
                        )]
                    }
                    // grid-template-*: repeat(<number>, minmax(min-content, 1fr));
                    crate::GridTemplateMinSize::MinContent => {
                        vec![repeat(
                            template.repeat,
                            vec![minmax(min_content(), fr(1.0_f32))],
                        )]
                    }
                    // grid-template-*: repeat(<number>, minmax(0, max-content))
                    crate::GridTemplateMinSize::MaxContent => {
                        vec![repeat(
                            template.repeat,
                            vec![minmax(length(0.0_f32), max_content())],
                        )]
                    }
                }
            })
            .unwrap_or_default()
        }

        let mut out = taffy::style::Style {
            display: self.display.into(),
            block_flow: self.block_flow.map(|[vertical, block_reverse, inline_reverse]| taffy::BlockFlow {
                vertical, block_reverse, inline_reverse,
            }),
            overflow: self.overflow.into(),
            scrollbar_width: self.scrollbar_width.to_taffy(rem_size, scale_factor),
            kamin_scrollbars: kamin_scrollbars(self.kamin_scrollbars),
            position: self.position.into(),
            inset: self.inset.to_taffy(rem_size, scale_factor),
            size: self.size.to_taffy(rem_size, scale_factor),
            min_size: self.min_size.to_taffy(rem_size, scale_factor),
            max_size: self.max_size.to_taffy(rem_size, scale_factor),
            aspect_ratio: self.aspect_ratio,
            aspect_ratio_preferred_size: taffy::Size {
                width: self.aspect_ratio_preferred_size[0].map(|v| v * scale_factor),
                height: self.aspect_ratio_preferred_size[1].map(|v| v * scale_factor),
            },
            margin: self.margin.to_taffy(rem_size, scale_factor),
            padding: self.padding.to_taffy(rem_size, scale_factor),
            border: self.border_widths.to_taffy(rem_size, scale_factor),
            // Taffy's container alignments are no longer optional: an absent GPUI value is
            // the CSS initial value `normal`, which each layout mode resolves itself.
            align_items: alignment_adapter::items(
                self.align_items.map(Into::into),
                self.safe_alignment.0,
            )
            .unwrap_or(taffy::AlignItems::NORMAL),
            align_self: alignment_adapter::items(
                self.align_self.map(Into::into),
                self.safe_alignment.1,
            ),
            align_content: alignment_adapter::content(
                self.align_content.map(Into::into),
                self.safe_alignment.2,
            )
            .unwrap_or(taffy::AlignContent::NORMAL),
            justify_content: alignment_adapter::content(
                self.justify_content.map(Into::into),
                self.safe_alignment.3,
            )
            .unwrap_or(taffy::JustifyContent::NORMAL),
            gap: self.gap.to_taffy(rem_size, scale_factor),
            flex_direction: self.flex_direction.into(),
            flex_wrap: alignment_adapter::flex_wrap(self.flex_wrap.into(), self.flex_balance_lines),
            // KaminIDE patch: `flex-wrap: balance` + `flex-line-count`.
            flex_line_count: self.flex_balance_lines.max(1),
            // KaminIDE patch: обратная поперечная ось однострочного контейнера.
            flex_cross_reverse: self.flex_cross_reverse,
            block_baselines: self.block_baselines,
            block_container: self.block_container,
            // KaminIDE patch: `box-sizing: content-box` силами раскладки.
            box_sizing: if self.content_box {
                taffy::style::BoxSizing::ContentBox
            } else {
                taffy::style::BoxSizing::BorderBox
            },
            // KaminIDE patch: анонимный ряд строки прозрачен для долей высоты.
            percent_basis_from_parent: self.percent_basis_from_parent,
            // KaminIDE patch: `calc-size()`; длины выражения — в точки
            // раскладки (тот же множитель, что у прочих длин `to_taffy`).
            calc_size_content_box: self.calc_size_content_box,
            calc_size_basis: self.calc_size_basis.map(|basis| basis.map(|k| k.to_native(scale_factor)).unwrap_or_else(taffy::Dimension::auto)),
            calc_size_max: self.calc_size_max.map(|f| f.map(|(mul, add, max, min)|
                (mul, add * scale_factor, max * scale_factor, min * scale_factor))),
            calc_size: self.calc_size.map(|f| {
                f.map(|(mul, add, max, min)| {
                    (
                        mul,
                        add * scale_factor,
                        max * scale_factor,
                        min * scale_factor,
                    )
                })
            }),
            contained_intrinsic_size: taffy::Size {
                width: self.contained_intrinsic_size[0].map(|size| size * scale_factor),
                height: self.contained_intrinsic_size[1].map(|size| size * scale_factor),
            },
            // KaminIDE patch: `contain: layout` — базовых линий нет.
            contain: if self.hides_baseline {
                taffy::Contain::LAYOUT
            } else {
                taffy::Contain::NONE
            },
            // KaminIDE patch: `inline-block` — последняя базовая.
            baseline_from_last: self.baseline_from_last,
            baseline_unavailable: self.baseline_unavailable,
            no_inline_block_baseline: self.no_inline_block_baseline,
            table_cell_baseline: self.table_cell_baseline,
            table_collapsed_tracks: self.table_collapsed_tracks.clone(),
            // KaminIDE patch: базовая по оси x (вертикальное письмо).
            baseline_x_hint: self
                .baseline_x_hint
                .map(|(offset, from_right)| (offset * scale_factor, from_right)),
            baseline_x_flags: self.baseline_x_flags,
            grid_axis_reversed: Some(taffy::Size {
                width: self.grid_axis_reversed[0], height: self.grid_axis_reversed[1],
            }),
            // KaminIDE patch: `margin-trim`, физические биты сторон.
            margin_trim: self.margin_trim,
            // KaminIDE patch: раскладка лунками; порог в точках раскладки.
            grid_lanes: self.grid_lanes.map(|l| taffy::style::GridLanes {
                rows: l.rows,
                track_reverse: l.track_reverse,
                fill_reverse: l.fill_reverse,
                dense: l.dense,
                tolerance: l.tolerance * scale_factor,
                tolerance_pct: l.tolerance_pct,
                stack_block: l.stack_block,
            }),
            // KaminIDE patch: подсетка (css-grid-2 §9), биты taffy.
            subgrid: self.grid_subgrid,
            flex_basis: self.flex_basis.to_taffy(rem_size, scale_factor),
            // KaminIDE patch: пол GRIDMIN у таблицы-элемента.
            item_is_table: self.item_is_table,
            item_fit_content_inline: self.fit_content_inline,
            flex_grow: self.flex_grow,
            flex_shrink: self.flex_shrink,
            // KaminIDE patch: явный список дорожек имеет приоритет — он
            // выражает то, чего короткая форма не умеет (колонка по
            // содержимому, фиксированная ширина, `minmax`).
            grid_template_rows: match &self.grid_template_rows {
                Some(tracks) => tracks
                    .iter()
                    .map(|t| to_grid_track(t, scale_factor))
                    .collect(),
                None => to_grid_repeat(&self.grid_rows),
            },
            grid_template_columns: match &self.grid_template_cols {
                Some(tracks) => tracks
                    .iter()
                    .map(|t| to_grid_track(t, scale_factor))
                    .collect(),
                None => match self.grid_cols_min {
                    // repeat(auto-fill, minmax(<min>, 1fr))
                    Some(min) => vec![repeat(
                        if self.grid_cols_fit {
                            taffy::style::RepetitionCount::AutoFit
                        } else {
                            taffy::style::RepetitionCount::AutoFill
                        },
                        vec![minmax(length(f32::from(min) * scale_factor), fr(1.0))],
                    )],
                    None => to_grid_repeat(&self.grid_cols),
                },
            },
            // KaminIDE patch: выравнивание вдоль главной оси и неявные дорожки.
            justify_items: alignment_adapter::items(
                self.justify_items.map(Into::into),
                self.safe_justify_alignment.0,
            )
            .unwrap_or(taffy::AlignItems::NORMAL),
            justify_self: alignment_adapter::items(
                self.justify_self.map(Into::into),
                self.safe_justify_alignment.1,
            ),
            grid_auto_flow: match self.grid_auto_flow.unwrap_or_default() {
                crate::GridAutoFlow::Row => taffy::GridAutoFlow::Row,
                crate::GridAutoFlow::Column => taffy::GridAutoFlow::Column,
                crate::GridAutoFlow::RowDense => taffy::GridAutoFlow::RowDense,
                crate::GridAutoFlow::ColumnDense => taffy::GridAutoFlow::ColumnDense,
            },
            // KaminIDE patch: список неявных дорожек сильнее одиночной.
            grid_auto_rows: if self.grid_auto_rows_list.is_empty() {
                to_auto_track(&self.grid_auto_rows, scale_factor).into()
            } else {
                self.grid_auto_rows_list
                    .iter()
                    .filter_map(|t| match to_grid_track::<String>(t, scale_factor) {
                        taffy::GridTemplateComponent::Single(one) => Some(one),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .into()
            },
            // KaminIDE patch: список неявных дорожек сильнее одиночной.
            grid_auto_columns: if self.grid_auto_cols_list.is_empty() {
                to_auto_track(&self.grid_auto_cols, scale_factor).into()
            } else {
                self.grid_auto_cols_list
                    .iter()
                    .filter_map(|t| match to_grid_track::<String>(t, scale_factor) {
                        taffy::GridTemplateComponent::Single(one) => Some(one),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .into()
            },
            grid_row: self
                .grid_location
                .as_ref()
                .map(|location| to_grid_line(&location.row))
                .unwrap_or_default(),
            grid_column: self
                .grid_location
                .as_ref()
                .map(|location| to_grid_line(&location.column))
                .unwrap_or_default(),
            ..Default::default()
        };
        if let Some(keyword) = self.sizing_keywords[0] {
            out.size.width = keyword.to_native(scale_factor);
        }
        if let Some(keyword) = self.sizing_keywords[1] {
            out.size.height = keyword.to_native(scale_factor);
        }
        let intrinsic_keyword = |keyword: Option<crate::CssSizingKeyword>| match keyword {
            Some(crate::CssSizingKeyword::MinContent) => Some(taffy::AvailableSpace::MinContent),
            Some(crate::CssSizingKeyword::MaxContent) => Some(taffy::AvailableSpace::MaxContent),
            _ => None,
        };
        out.item_min_size_keywords = taffy::Size {
            width: intrinsic_keyword(self.min_sizing_keywords[0]),
            height: intrinsic_keyword(self.min_sizing_keywords[1]),
        };
        out.item_max_size_keywords = taffy::Size {
            width: intrinsic_keyword(self.max_sizing_keywords[0]),
            height: intrinsic_keyword(self.max_sizing_keywords[1]),
        };
        if let Some(names) = self.grid_line_names.as_deref() {
            apply_grid_line_names(&mut out, names);
        }
        out
    }
}

/// KaminIDE patch: имена линий сетки и именованные грани — в стиль taffy
/// (его `NamedLineResolver` разрешает их, в том числе через подсетки).
fn apply_grid_line_names(out: &mut taffy::style::Style, names: &crate::GridLineNames) {
    use taffy::style::{GridTemplateComponent, RepetitionCount};
    // Имена линий между КОМПОНЕНТАМИ шаблона (компонентов на один меньше,
    // чем линий); имена внутри авто-повтора — в сам повтор.
    fn template(
        components: &mut [GridTemplateComponent<String>],
        axis: &crate::GridAxisLineNames,
    ) -> Vec<Vec<String>> {
        let mut lines = axis.before.clone();
        if axis.repeat.is_some() {
            lines.extend(axis.after.iter().cloned());
        }
        lines.resize(components.len() + 1, Vec::new());
        // Разрешитель имён taffy ждёт у КАЖДОГО повтора список имён по его
        // линиям (дорожек + 1): с пустым списком счётчик линий уходил в
        // минус (`named.rs`, вычитание из `u16`).
        for component in components.iter_mut() {
            if let GridTemplateComponent::Repeat(repeat) = component {
                repeat
                    .line_names
                    .resize(repeat.tracks.len() + 1, Vec::new());
            }
        }
        if let Some(body) = &axis.repeat {
            for component in components.iter_mut() {
                if let GridTemplateComponent::Repeat(repeat) = component
                    && matches!(
                        repeat.count,
                        RepetitionCount::AutoFill | RepetitionCount::AutoFit
                    )
                {
                    let mut body = body.clone();
                    body.resize(repeat.tracks.len() + 1, Vec::new());
                    repeat.line_names = body;
                    break;
                }
            }
        }
        lines
    }
    fn subgrid(axis: &crate::GridAxisLineNames) -> taffy::style::SubgridLineNames<String> {
        taffy::style::SubgridLineNames {
            before: axis.before.clone(),
            repeat: axis.repeat.clone(),
            after: axis.after.clone(),
        }
    }
    fn placement(p: &crate::GridNamedLine) -> taffy::GridPlacement<String> {
        match p {
            crate::GridNamedLine::Line(name, n) => {
                taffy::GridPlacement::NamedLine(name.clone(), *n)
            }
            crate::GridNamedLine::Span(name, n) => {
                taffy::GridPlacement::NamedSpan(name.clone(), (*n).max(1))
            }
        }
    }
    if let Some(axis) = &names.columns {
        out.grid_template_column_names = template(&mut out.grid_template_columns, axis);
    }
    if let Some(axis) = &names.rows {
        out.grid_template_row_names = template(&mut out.grid_template_rows, axis);
    }
    if !names.areas.is_empty() {
        out.grid_template_areas = Some(taffy::style::GridTemplateAreas {
            areas: names
                .areas
                .iter()
                .map(|(name, r0, r1, c0, c1)| taffy::style::GridTemplateArea {
                    name: name.clone(),
                    row_start: *r0,
                    row_end: *r1,
                    column_start: *c0,
                    column_end: *c1,
                })
                .collect(),
            row_count: names.area_size.0,
            column_count: names.area_size.1,
        });
    }
    out.subgrid_column_names = names.subgrid_columns.as_ref().map(subgrid);
    out.subgrid_row_names = names.subgrid_rows.as_ref().map(subgrid);
    // Числовая грань сильнее имени: имя пишется только на месте `auto`.
    let auto = |p: &taffy::GridPlacement<String>| matches!(p, taffy::GridPlacement::Auto);
    if let Some(p) = &names.column[0]
        && auto(&out.grid_column.start)
    {
        out.grid_column.start = placement(p);
    }
    if let Some(p) = &names.column[1]
        && auto(&out.grid_column.end)
    {
        out.grid_column.end = placement(p);
    }
    if let Some(p) = &names.row[0]
        && auto(&out.grid_row.start)
    {
        out.grid_row.start = placement(p);
    }
    if let Some(p) = &names.row[1]
        && auto(&out.grid_row.end)
    {
        out.grid_row.end = placement(p);
    }
}

impl ToTaffy<f32> for AbsoluteLength {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> f32 {
        // KaminIDE patch: no pre-layout snapping of authored lengths (upstream
        // rounds them to device pixels here). CSS layout is fractional; edges
        // are snapped once, on absolute coordinates, in `layout_bounds`, and
        // border widths by the HTML painter (`border_snap`). See decisions.md.
        self.to_pixels(rem_size).0 * scale_factor
    }
}

impl ToTaffy<taffy::style::LengthPercentageAuto> for Length {
    fn to_taffy(
        &self,
        rem_size: Pixels,
        scale_factor: f32,
    ) -> taffy::prelude::LengthPercentageAuto {
        match self {
            Length::Definite(length) => length.to_taffy(rem_size, scale_factor),
            Length::Auto => taffy::prelude::LengthPercentageAuto::auto(),
        }
    }
}

impl ToTaffy<taffy::style::Dimension> for Length {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> taffy::prelude::Dimension {
        match self {
            Length::Definite(length) => length.to_taffy(rem_size, scale_factor),
            Length::Auto => taffy::prelude::Dimension::auto(),
        }
    }
}

impl ToTaffy<taffy::style::LengthPercentage> for DefiniteLength {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> taffy::style::LengthPercentage {
        match self {
            DefiniteLength::Absolute(length) => length.to_taffy(rem_size, scale_factor),
            DefiniteLength::Fraction(fraction) => {
                taffy::style::LengthPercentage::percent(*fraction)
            }
            DefiniteLength::Calc(add, fraction) => taffy::style::LengthPercentage::calc(
                taffy::tree::calc_handle(add * scale_factor, *fraction),
            ),
            DefiniteLength::Math(math) => {
                taffy::style::LengthPercentage::calc(math_handle(*math, scale_factor))
            }
        }
    }
}

impl ToTaffy<taffy::style::LengthPercentageAuto> for DefiniteLength {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> taffy::style::LengthPercentageAuto {
        match self {
            DefiniteLength::Absolute(length) => length.to_taffy(rem_size, scale_factor),
            DefiniteLength::Fraction(fraction) => {
                taffy::style::LengthPercentageAuto::percent(*fraction)
            }
            DefiniteLength::Calc(add, fraction) => taffy::style::LengthPercentageAuto::calc(
                taffy::tree::calc_handle(add * scale_factor, *fraction),
            ),
            DefiniteLength::Math(math) => {
                taffy::style::LengthPercentageAuto::calc(math_handle(*math, scale_factor))
            }
        }
    }
}

impl ToTaffy<taffy::style::Dimension> for DefiniteLength {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> taffy::style::Dimension {
        match self {
            DefiniteLength::Absolute(length) => length.to_taffy(rem_size, scale_factor),
            DefiniteLength::Fraction(fraction) => taffy::style::Dimension::percent(*fraction),
            DefiniteLength::Calc(add, fraction) => taffy::style::Dimension::calc(
                taffy::tree::calc_handle(add * scale_factor, *fraction),
            ),
            DefiniteLength::Math(math) => {
                taffy::style::Dimension::calc(math_handle(*math, scale_factor))
            }
        }
    }
}

/// KaminIDE patch: the calc handle of a math function length. Taffy works in
/// device pixels: the term takes the basis back to logical pixels and scales
/// the length again. A freed slot (a style used without its leases) is the
/// null handle, 0.
fn math_handle(math: crate::MathLength, scale_factor: f32) -> taffy::CalcHandle {
    math.term(scale_factor)
        .map_or(taffy::CalcHandle::from_bits(0), taffy::tree::calc_term_handle)
}

impl ToTaffy<taffy::style::LengthPercentage> for AbsoluteLength {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> taffy::style::LengthPercentage {
        taffy::style::LengthPercentage::length(self.to_taffy(rem_size, scale_factor))
    }
}

impl ToTaffy<taffy::style::LengthPercentageAuto> for AbsoluteLength {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> taffy::style::LengthPercentageAuto {
        taffy::style::LengthPercentageAuto::length(self.to_taffy(rem_size, scale_factor))
    }
}

impl ToTaffy<taffy::style::Dimension> for AbsoluteLength {
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> taffy::style::Dimension {
        taffy::style::Dimension::length(self.to_taffy(rem_size, scale_factor))
    }
}

impl<T, T2> From<TaffyPoint<T>> for Point<T2>
where
    T: Into<T2>,
    T2: Clone + Debug + Default + PartialEq,
{
    fn from(point: TaffyPoint<T>) -> Point<T2> {
        Point {
            x: point.x.into(),
            y: point.y.into(),
        }
    }
}

impl<T, T2> From<Point<T>> for TaffyPoint<T2>
where
    T: Into<T2> + Clone + Debug + Default + PartialEq,
{
    fn from(val: Point<T>) -> Self {
        TaffyPoint {
            x: val.x.into(),
            y: val.y.into(),
        }
    }
}

impl<T, U> ToTaffy<TaffySize<U>> for Size<T>
where
    T: ToTaffy<U> + Clone + Debug + Default + PartialEq,
{
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> TaffySize<U> {
        TaffySize {
            width: self.width.to_taffy(rem_size, scale_factor),
            height: self.height.to_taffy(rem_size, scale_factor),
        }
    }
}

impl<T, U> ToTaffy<TaffyRect<U>> for Edges<T>
where
    T: ToTaffy<U> + Clone + Debug + Default + PartialEq,
{
    fn to_taffy(&self, rem_size: Pixels, scale_factor: f32) -> TaffyRect<U> {
        TaffyRect {
            top: self.top.to_taffy(rem_size, scale_factor),
            right: self.right.to_taffy(rem_size, scale_factor),
            bottom: self.bottom.to_taffy(rem_size, scale_factor),
            left: self.left.to_taffy(rem_size, scale_factor),
        }
    }
}

impl<T, U> From<TaffySize<T>> for Size<U>
where
    T: Into<U>,
    U: Clone + Debug + Default + PartialEq,
{
    fn from(taffy_size: TaffySize<T>) -> Self {
        Size {
            width: taffy_size.width.into(),
            height: taffy_size.height.into(),
        }
    }
}

impl<T, U> From<Size<T>> for TaffySize<U>
where
    T: Into<U> + Clone + Debug + Default + PartialEq,
{
    fn from(size: Size<T>) -> Self {
        TaffySize {
            width: size.width.into(),
            height: size.height.into(),
        }
    }
}

/// The space available for an element to be laid out in
#[derive(Copy, Clone, Default, Debug, Eq, PartialEq)]
pub enum AvailableSpace {
    /// The amount of space available is the specified number of pixels
    Definite(Pixels),
    /// The amount of space available is indefinite and the node should be laid out under a min-content constraint
    #[default]
    MinContent,
    /// The amount of space available is indefinite and the node should be laid out under a max-content constraint
    MaxContent,
}

impl AvailableSpace {
    /// Returns a `Size` with both width and height set to `AvailableSpace::MinContent`.
    ///
    /// This function is useful when you want to create a `Size` with the minimum content constraints
    /// for both dimensions.
    ///
    /// # Examples
    ///
    /// ```
    /// use gpui::AvailableSpace;
    /// let min_content_size = AvailableSpace::min_size();
    /// assert_eq!(min_content_size.width, AvailableSpace::MinContent);
    /// assert_eq!(min_content_size.height, AvailableSpace::MinContent);
    /// ```
    pub const fn min_size() -> Size<Self> {
        Size {
            width: Self::MinContent,
            height: Self::MinContent,
        }
    }
}

impl From<AvailableSpace> for TaffyAvailableSpace {
    fn from(space: AvailableSpace) -> TaffyAvailableSpace {
        match space {
            AvailableSpace::Definite(Pixels(value)) => TaffyAvailableSpace::Definite(value),
            AvailableSpace::MinContent => TaffyAvailableSpace::MinContent,
            AvailableSpace::MaxContent => TaffyAvailableSpace::MaxContent,
        }
    }
}

impl From<TaffyAvailableSpace> for AvailableSpace {
    fn from(space: TaffyAvailableSpace) -> AvailableSpace {
        match space {
            TaffyAvailableSpace::Definite(value) => AvailableSpace::Definite(Pixels(value)),
            TaffyAvailableSpace::MinContent => AvailableSpace::MinContent,
            TaffyAvailableSpace::MaxContent => AvailableSpace::MaxContent,
        }
    }
}

impl From<Pixels> for AvailableSpace {
    fn from(pixels: Pixels) -> Self {
        AvailableSpace::Definite(pixels)
    }
}

impl From<Size<Pixels>> for Size<AvailableSpace> {
    fn from(size: Size<Pixels>) -> Self {
        Size {
            width: AvailableSpace::Definite(size.width),
            height: AvailableSpace::Definite(size.height),
        }
    }
}

/// KaminIDE patch: копит время замеров содержимого (`frame_perf::MEASURE_US`).
struct MeasureTimer(std::time::Instant);
impl Drop for MeasureTimer {
    fn drop(&mut self) {
        crate::frame_perf::MEASURE_US.fetch_add(
            self.0.elapsed().as_micros() as u32,
            std::sync::atomic::Ordering::Relaxed,
        );
    }
}

/// KaminIDE patch: the bars layout decides (`KaminScrollbars`) in Taffy's terms.
fn kamin_scrollbars(s: crate::KaminScrollbars) -> taffy::style::ScrollbarLayout {
    taffy::style::ScrollbarLayout::new(
        taffy::geometry::Point { x: s.auto[0], y: s.auto[1] },
        s.viewport,
        s.proxy,
        s.root_gutter.map(|[left, top, right, bottom]| taffy::style::RootGutter {
            assumed: taffy::style::RootGutter::sides(taffy::geometry::Rect { left, right, top, bottom }),
            grow: s.root_gutter_grow,
        }),
    )
}
