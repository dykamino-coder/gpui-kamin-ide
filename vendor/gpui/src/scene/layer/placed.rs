//! KaminIDE patch: the box runs and value bindings a paint record carries
//! into the scenes it is placed in.
//!
//! The paint of a fragmented child (the columns of a multicol) is recorded
//! once in a scene of its own (`Window::record_paint_segments`) and placed in
//! each fragment by a shift and a clip (`Scene::replay_placed`). Without the
//! runs the record's commands reach a layer as anonymous copies: no box owns
//! them, and a paint-only edit of a box inside paints the frame again. A
//! record painted while a layer records keeps the runs of its boxes and the
//! quads their values bind (`Scene::record_runs`); every placement moves them
//! with the commands into the scene it lands in, down to the layer. A box in
//! N fragments then has N runs, each placed by its fragment's shift and clip,
//! and a later recording of the box is placed the same way (`place_run`), so
//! the layer keeps the commands a paint from scratch makes (Blink keeps
//! display items per client and fragment, `ScopedDisplayItemFragment`). A
//! record with composition groups or hoisted backdrops is placed through an
//! adopted copy (`Window::adopt_scene`) and carries nothing: its boxes are
//! not the layer's, as before.

use super::super::{PaintOperation, ScaledPixels, Scene, record};
use super::{Binding, BoxRange, ink_of};
use crate::{Bounds, Point, Window};
use std::sync::atomic::Ordering::Relaxed;

mod empty;

/// Refusing a host preserves its owner's own runs and background bindings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Unheld {
    Owner(u32),
    Host(u32),
}

impl Unheld {
    pub(crate) fn run(owner: u32, painter: super::RunPainter) -> Self {
        match painter {
            super::RunPainter::Host(_) => Self::Host(owner),
            _ => Self::Owner(owner),
        }
    }
}

/// No command landed for this source command.
const NONE: u32 = u32::MAX;
/// More than one placement of the source command landed in one scene.
const MANY: u32 = u32::MAX - 1;

/// How commands came to a scene from the scene they were painted in: moved
/// by `offset`, then cut by `clip` (device pixels).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Placed {
    pub(crate) offset: Point<ScaledPixels>,
    pub(crate) clip: Option<Bounds<ScaledPixels>>,
}

impl Placed {
    /// This placement, then `next`.
    pub(crate) fn then(self, next: Placed) -> Placed {
        let moved = self.clip.map(|c| record::geometry::bounds(c, next.offset));
        let clip = match (moved, next.clip) {
            (Some(a), Some(b)) => Some(a.intersect(&b)),
            (a, b) => a.or(b),
        };
        let offset = Point {
            x: ScaledPixels(self.offset.x.0 + next.offset.x.0),
            y: ScaledPixels(self.offset.y.0 + next.offset.y.0),
        };
        Placed { offset, clip }
    }

    pub(super) fn bounds(&self, bounds: Bounds<ScaledPixels>) -> Bounds<ScaledPixels> {
        let moved = record::geometry::bounds(bounds, self.offset);
        self.clip.map_or(moved, |clip| moved.intersect(&clip))
    }
}

/// Where one source command landed: its command, its quad (paint order) and
/// how it was placed.
#[derive(Clone, Copy, Debug)]
pub(crate) struct PlacedOp {
    op: u32,
    quad: u32,
    placed: Placed,
}

/// Where the commands of a scene being placed land, by source command.
pub(crate) struct PlacedMap {
    /// The one placement of a replay; `None` while freezing segments, whose
    /// commands each take their route's placement.
    at: Option<Placed>,
    ops: Vec<PlacedOp>,
    /// Per-run routes exist only while freezing a segmented draft.
    runs: Vec<Option<Option<Placed>>>,
}

impl PlacedMap {
    /// A map for a replay (`at`) or for `len` commands of a draft (`None`).
    pub(crate) fn new(at: Option<Placed>, len: usize) -> Self {
        let none = PlacedOp { op: NONE, quad: NONE, placed: Placed::default() };
        let ops = if at.is_some() { Vec::new() } else { vec![none; len] };
        Self { at, ops, runs: Vec::new() }
    }

    /// The route of a host with no admitted commands; `None` is ambiguous.
    pub(crate) fn run(map: &mut Option<Self>, index: usize, placed: Option<Placed>) {
        if let Some(map) = map {
            map.runs.resize(map.runs.len().max(index + 1), None);
            map.runs[index] = Some(placed);
        }
    }

    /// The next source command of a replay landed nowhere.
    pub(crate) fn skip(map: &mut Option<Self>) {
        if let Some(map) = map {
            let placed = map.at.unwrap_or_default();
            map.ops.push(PlacedOp { op: NONE, quad: NONE, placed });
        }
    }

    /// The next source command of a replay landed as command `op`.
    pub(crate) fn land(map: &mut Option<Self>, op: usize, quad: Option<usize>) {
        if let Some(map) = map {
            let placed = map.at.unwrap_or_default();
            let quad = quad.map_or(NONE, |q| q as u32);
            map.ops.push(PlacedOp { op: op as u32, quad, placed });
        }
    }

    /// Source command `source` of a draft landed as command `op`.
    pub(crate) fn set(map: &mut Option<Self>, source: usize, op: usize, quad: Option<usize>, placed: Placed) {
        let Some(entry) = map.as_mut().and_then(|m| m.ops.get_mut(source)) else {
            return;
        };
        *entry = if entry.op == NONE {
            PlacedOp { op: op as u32, quad: quad.map_or(NONE, |q| q as u32), placed }
        } else {
            PlacedOp { op: MANY, quad: MANY, placed }
        };
    }
}

/// The box runs and bindings of a paint record, in its commands.
#[derive(Clone, Debug, Default)]
pub(crate) struct RecordRuns {
    pub(crate) boxes: Vec<BoxRange>,
    pub(crate) bindings: Vec<Binding>,
    /// Owners whose paint reached this scene outside their runs (a run or
    /// binding that could not be placed, a record placed as an adopted
    /// copy): the layer holds none of their runs and bindings
    /// (`SceneLayer::finish`), so an edit of such a box paints the layer
    /// anew instead of writing some of its copies and leaving the others.
    pub(crate) unheld: Vec<Unheld>,
}

impl RecordRuns {
    /// These runs where `map` placed their commands in `dest`. A run whose
    /// commands landed nowhere keeps an empty host place or a clipped box;
    /// the owner of one placed twice or by different placements is unheld.
    pub(crate) fn carry(&self, map: &PlacedMap, dest: &Scene) -> RecordRuns {
        let mut out = RecordRuns { unheld: self.unheld.clone(), ..RecordRuns::default() };
        for (index, run) in self.boxes.iter().enumerate() {
            let mut span: Option<(u32, u32)> = None;
            let mut placed: Option<Placed> = None;
            let route = map.runs.get(index).copied().flatten();
            let mut whole = route != Some(None);
            for source in run.ops.clone() {
                let Some(m) = map.ops.get(source as usize) else {
                    whole = false;
                    break;
                };
                if m.op == NONE {
                    continue;
                }
                whole &= m.op != MANY && placed.is_none_or(|p| p == m.placed);
                placed = Some(m.placed);
                span = Some(span.map_or((m.op, m.op), |(a, _)| (a, m.op)));
            }
            let (Some((first, last)), Some(placed), true) = (span, placed, whole) else {
                if !whole {
                    super::layer_counters::RUNS_UNPLACED.fetch_add(1, Relaxed);
                    out.unheld.push(Unheld::run(run.owner, run.env.painter));
                } else if let Some(empty) = empty::run(run, map, dest, route.flatten()) {
                    out.boxes.push(empty);
                }
                // Otherwise the run is not in this scene: a replay places
                // every empty host (`map.at`), and a frozen segment routes
                // each host it captured (`PlacedMap::run`, an ambiguous route
                // unholds above). A host with neither belongs to another
                // segment of the draft, where it is carried.
                continue;
            };
            let ops = first..last + 1;
            let ink = dest.paint_operations[first as usize..=last as usize]
                .iter()
                .filter_map(|op| match op {
                    PaintOperation::Primitive(p) => Some(ink_of(p)),
                    _ => None,
                })
                .filter(|b| !b.is_empty())
                .reduce(|a, b| a.union(&b));
            let moved = placed.bounds(run.area);
            let (env, replaceable) = landed(run, dest, placed.offset);
            out.boxes.push(BoxRange {
                owner: run.owner,
                area: ink.map_or(moved, |ink| ink.union(&moved)),
                ink,
                ops,
                env,
                replaceable,
                placed: Some(run.placed.map_or(placed, |p| p.then(placed))),
                group: run.group,
            });
        }
        for binding in &self.bindings {
            match map.ops.get(binding.op as usize) {
                Some(m) if m.op == NONE => {}
                Some(m) if m.op < MANY && m.quad < MANY => {
                    out.bindings.push(Binding { op: m.op, quad: m.quad, ..*binding });
                }
                _ => out.unheld.push(Unheld::Owner(binding.owner)),
            }
        }
        out
    }

    /// These runs placed as one copy, not by a shift and clip: every owner
    /// they hold is unheld.
    pub(crate) fn dropped(&self) -> RecordRuns {
        super::layer_counters::RUNS_UNPLACED.fetch_add(self.boxes.len() as u64, Relaxed);
        let owners = self.boxes.iter().map(|b| Unheld::run(b.owner, b.env.painter))
            .chain(self.bindings.iter().map(|b| Unheld::Owner(b.owner)));
        let mut unheld: Vec<Unheld> = self.unheld.iter().copied().chain(owners).collect();
        unheld.sort_unstable();
        unheld.dedup();
        RecordRuns { unheld, ..RecordRuns::default() }
    }

    /// Append `other`.
    pub(crate) fn extend(&mut self, other: RecordRuns) {
        self.boxes.extend(other.boxes);
        self.bindings.extend(other.bindings);
        self.unheld.extend(other.unheld);
    }
}

/// The paint state of `run` carried into `dest`, and whether it stays
/// replaceable. Its commands land under the node `dest` copies them under
/// (`Scene::mark_copied`), so a later recording placed as they were lands
/// there too (`place_run`). A run painted under a node opened inside its
/// record lands with that record's carried marks instead, which a later
/// recording does not repeat: the box paints the layer anew.
///
/// KaminIDE patch: its curve node is carried as its commands are, moved by
/// the placement's `offset` and landed in `dest`'s place
/// (`corner_clip::carried`); `place_run` lands a repaint under it.
fn landed(run: &BoxRange, dest: &Scene, offset: Point<ScaledPixels>) -> (crate::scene::BoxEnv, bool) {
    let curve = crate::scene::corner_clip::carried_curve(&run.env.curve, offset, dest.scroll.place);
    match run.env.node {
        Some(_) => (crate::scene::BoxEnv { curve, ..run.env.clone() }, false),
        None => (crate::scene::BoxEnv { node: dest.scroll.open, curve, ..run.env.clone() }, run.replaceable),
    }
}

/// Whether `run` is the empty run of a box its placement clipped away
/// (`empty_run`): a box painted directly keeps no placement.
fn is_clipped_away(run: &BoxRange) -> bool {
    run.ops.is_empty() && run.placed.is_some()
        && !matches!(run.env.painter, super::RunPainter::Host(_))
}

/// The runs of a finished layer: the empty runs of a box clipped away in
/// one placement are dropped where another placement painted the box, as
/// before such runs were kept; a box clipped away in every placement keeps
/// one empty run over the union of its areas.
pub(crate) fn settle_clipped_away(boxes: &mut Vec<BoxRange>) {
    if !boxes.iter().any(is_clipped_away) {
        return;
    }
    let mut painted: Vec<u32> = boxes.iter().filter(|b| !is_clipped_away(b)).map(|b| b.owner).collect();
    painted.sort_unstable();
    painted.dedup();
    let mut kept: std::collections::HashMap<u32, usize> = std::collections::HashMap::new();
    let mut out = Vec::with_capacity(boxes.len());
    for run in boxes.drain(..) {
        if !is_clipped_away(&run) {
            out.push(run);
        } else if painted.binary_search(&run.owner).is_err() {
            match kept.get(&run.owner) {
                Some(&at) => {
                    let first: &mut BoxRange = &mut out[at];
                    first.area = first.area.union(&run.area);
                }
                None => {
                    kept.insert(run.owner, out.len());
                    out.push(run);
                }
            }
        }
    }
    *boxes = out;
}

impl Scene {
    /// A record with groups or hoisted backdrops carries no runs: it is
    /// placed as one adopted copy, and the owners of the runs it kept
    /// before the group are unheld.
    pub(crate) fn end_record_runs(&mut self) {
        if !self.groups.is_empty() || !self.hoisted_backdrops.is_empty() {
            if let Some(runs) = self.book.record_runs.as_mut() {
                **runs = runs.dropped();
            }
        }
    }
}

/// The runs and bindings of a layer without those of the `unheld` owners,
/// whose paint reached the layer outside their runs: the layer holds no copy
/// of such a box (`LayerHandle::holds_box` is false, a value write refuses),
/// so its edit paints the layer anew instead of writing some copies.
pub(crate) fn release_unheld(bindings: &mut Vec<Binding>, boxes: &mut Vec<BoxRange>, mut unheld: Vec<Unheld>) {
    if unheld.is_empty() {
        return;
    }
    unheld.sort_unstable();
    let held = |owner: u32| unheld.binary_search(&Unheld::Owner(owner)).is_err();
    bindings.retain(|b| held(b.owner));
    boxes.retain(|b| held(b.owner) &&
        (!matches!(b.env.painter, super::RunPainter::Host(_))
            || unheld.binary_search(&Unheld::Host(b.owner)).is_err()));
}

/// The commands `scene` (a recording of one run's box, with its `bindings`)
/// would have where the run was placed: placed by `placed` into a new scene.
/// The copy lands under the run's node (`env`) as the record's copy landed
/// (`BoxEnv::node`, `Scene::mark_copied`). `None` when they cannot be placed by a shift, or
/// that node cannot take them as it took the record's (the box paints anew).
pub(crate) fn place_run(
    scene: Scene,
    bindings: Vec<Binding>,
    placed: Placed,
    env: &crate::scene::BoxEnv,
) -> Option<(Scene, Vec<Binding>)> {
    let mut out = Scene::default();
    out.book.placed_map = Some(PlacedMap::new(Some(placed), 0));
    out.scroll.open = env.node;
    // KaminIDE patch: painted in the record's coordinates under the run's
    // curve (`BoxEnv::curve`, where its commands landed), its commands moved
    // by the placement land back under that curve, as a moved retained part
    // lands (`Window::with_curve_landing`).
    let curve = env.curve.id();
    let from = crate::scene::corner_clip::moved(curve, placed.offset);
    out.scroll.place = (from != curve).then_some(crate::scene::CurveLanding { from, to: curve, level: None });
    let done = out.replay_placed(&scene, placed.offset, placed.clip);
    out.scroll.open = None;
    out.scroll.place = None;
    if !done || out.scroll.lost || out.scroll.unpivoted {
        return None;
    }
    let map = out.book.placed_map.take()?;
    let bindings = bindings
        .into_iter()
        .filter_map(|b| {
            let m = map.ops.get(b.op as usize)?;
            (m.op < MANY && m.quad < MANY).then_some(Binding { op: m.op, quad: m.quad, ..b })
        })
        .collect();
    Some((out, bindings))
}

impl Window {
    /// Keep the box runs of the record painting into the current scene, when
    /// a layer records.
    pub(crate) fn begin_record_runs(&mut self) {
        if self.layer_recording.is_some() {
            self.next_frame.scene.book.record_runs = Some(Box::default());
        }
    }

    /// `Scene::replay_placed` of `scene` into the current scene, carrying the
    /// record's box runs and bindings to the record being painted here or to
    /// the layer being recorded. Where they cannot be carried (the record is
    /// not placed by a shift, or lands in a group's scene, composited as one
    /// result) its owners are unheld there instead. `false`: nothing placed
    /// and nothing carried; the caller places a copy and carries the runs
    /// (`place_record_copy`).
    pub(crate) fn replay_placed_carrying(
        &mut self,
        scene: &Scene,
        offset: Point<ScaledPixels>,
        clip: Option<Bounds<ScaledPixels>>,
    ) -> bool {
        let here = &self.next_frame.scene;
        let into = self.takes_record_runs();
        // A group of a layer keeps runs (`grouped_layer`): placed there as in a record.
        let kept_here = here.book.record_runs.is_some() || here.book.group_runs.is_some();
        let takes = scene.book.record_runs.is_some()
            && if here.in_group { kept_here } else { self.layer_recording.is_some() };
        if takes {
            self.next_frame.scene.book.placed_map = Some(PlacedMap::new(Some(Placed { offset, clip }), 0));
        }
        let done = self.next_frame.scene.replay_placed(scene, offset, clip);
        let map = self.next_frame.scene.book.placed_map.take();
        let Some(runs) = scene.book.record_runs.as_deref().filter(|_| into) else {
            return done;
        };
        if !done {
            return false;
        }
        let carried = match map {
            Some(map) => runs.carry(&map, &self.next_frame.scene),
            None => runs.dropped(),
        };
        self.deliver_record_runs(carried);
        true
    }

}
