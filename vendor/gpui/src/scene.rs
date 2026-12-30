// todo("windows"): remove
#![cfg_attr(windows, allow(dead_code))]

mod analytic_gradient;
pub use analytic_gradient::{AnalyticGradient, GradientQuad, GradientDescriptor, GradientStop, GradientData};
mod layer;
pub use layer::{HostRun, LayerHandle, LayerPainter, LayerRunUsage, LayerValue, SceneLayer, layer_counters};
pub(crate) use layer::{Binding, BoxContents, BoxEnv, RunPainter, BoxRange, LayerOp, LayerSlot, OpenBox, Unheld, ink_of, place_run, release_unheld};
pub(crate) use layer::no_run;
mod damage;
pub(crate) mod image_resources;
mod heap_masks;
mod record; mod group_replay; pub(crate) use group_replay::GroupLabel;
#[doc(hidden)]
pub use damage::{DAMAGE_TILE, FrameShift, SHIFT_KIND_NAMES, SHIFT_KINDS, SHIFT_RECTS, SceneDamage, ShiftStats, set_shift_budget_us};
mod vector_transform;
pub(crate) mod corner_clip;
pub use corner_clip::{CornerClip, Curve, CurveId, with_corner_clips};
pub(crate) use corner_clip::CurveLanding;
mod projected;
pub use projected::homography_image;
pub(crate) mod affine_transform;
pub(crate) mod segments;
pub(crate) mod scroll_marks;
mod transform_pivot;
pub use transform_pivot::{QuarterSnap, TransformBuild, TransformPivot};
pub(crate) mod hits;
pub use hits::{HitClip, HitTarget, InlineHit, hit_counters};
impl Scene {
    /// KaminIDE patch: the display list's buffers for the engine bench's memory report
    /// (`crate::heap_report`). Paths' vertices and the bounds tree nodes are not walked.
    pub(crate) fn heap_report(&self, sink: &mut crate::heap_report::HeapSink) {
        use crate::heap_report::vec;
        let path = "display-list/scene";
        vec(sink, path, &self.paint_operations);
        vec(sink, path, &self.groups);
        vec(sink, path, &self.blocks);
        vec(sink, path, &self.layer_stack);
        vec(sink, path, &self.shadows);
        vec(sink, path, &self.quads);
        vec(sink, path, &self.paths);
        vec(sink, path, &self.underlines);
        vec(sink, path, &self.monochrome_sprites);
        vec(sink, path, &self.subpixel_sprites);
        vec(sink, path, &self.polychrome_sprites);
        vec(sink, path, &self.surfaces);
        vec(sink, path, &self.book.layers);
        vec(sink, path, &self.book.layer_order);
        // The leaves this scene painted, their indices included.
        let hits = self.hits.bytes();
        if hits > 0 {
            sink("display-list/hit-entries", std::ptr::null(), hits);
        }
        heap_masks::report(self, sink);
    }
}

#[cfg(test)]
mod replay_tests;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::{
    AtlasTextureId, AtlasTile, Background, Bounds, ContentMask, Corners, Edges, Hsla, Pixels,
    Point, Radians, ScaledPixels, Size, bounds_tree::BoundsTree, point,
};
use std::{
    fmt::Debug,
    iter::Peekable,
    ops::{Add, Range, Sub},
    slice,
};

#[allow(non_camel_case_types, unused)]
#[expect(missing_docs)]
pub type PathVertex_ScaledPixels = PathVertex<ScaledPixels>;

#[expect(missing_docs)]
pub type DrawOrder = u32;

/// A boolean stored as a `u32` so that GPU-facing structs contain no
/// compiler-inserted padding bytes, which would be undefined behavior to
/// reinterpret as `&[u8]` when writing instance buffers. Guaranteed to be
/// `0` or `1` by construction; shaders read it as a `u32`/`uint`.
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
#[repr(transparent)]
pub struct PaddedBool32(u32);

impl From<bool> for PaddedBool32 {
    fn from(value: bool) -> Self {
        PaddedBool32(value as u32)
    }
}

/// KaminIDE patch: overlap orders from the bounds tree are spaced by this
/// step, leaving room below each level for per-primitive bottom-layer orders
/// (`push_bottom_layer`): equal orders are batched by primitive kind (quads
/// before sprites), which reversed document order between negative-z boxes
/// (shape-image-009: a z-index:-2 image drew over a z-index:-1 quad).
const ORDER_STEP: DrawOrder = 1024;
/// Sentinel on `layer_stack` for the bottom layer.
const BOTTOM_LAYER: DrawOrder = 0;

/// KaminIDE patch: поддерево, нарисованное в отдельный буфер.
///
/// Нужно там, где картинка сначала должна сложиться целиком и только потом
/// попасть в кадр: размытие поддерева (`filter: blur`), собственная
/// прозрачность группы (`opacity` без просвечивания детей друг через друга),
/// изоляция смешивания (`isolation: isolate`). Внутри — обычная сцена, её
/// рисуют теми же конвейерами, только в свою текстуру.
/// KaminIDE patch: `pub` + `doc(hidden)` — буферы групп рисует рендерер из
/// отдельного крейта `gpui_windows`, которому доступен лишь публичный API.
#[derive(Default, Clone)]
#[doc(hidden)]
#[allow(missing_docs)]
pub struct PaintGroup {
    /// KaminIDE patch: shared by the frame, the retained layer and the
    /// rendered frame that hold this group (one copy of its content), written
    /// through `scene_mut`; equal handles compare equal without a walk.
    pub scene: std::rc::Rc<Scene>,
    pub bounds: Bounds<ScaledPixels>,
    /// Радиус размытия готовой картинки группы; 0 — не размывать.
    pub blur_radius: f32,
    /// Режим смешивания группы с кадром (`mix-blend-mode`), 0 — обычный.
    ///
    /// Смешивать умеет и блендер, но лишь четырьмя формулами и только
    /// заливку одного узла. Готовый буфер группы даёт цвет источника
    /// целиком, а копия кадра — цвет назначения: обе стороны формулы CSS
    /// оказываются в шейдере, и режимы считаются все.
    pub blend: u32,
    /// Обрезка многоугольником (`clip-path: polygon(…)`), до восьми вершин.
    ///
    /// Прямоугольной маской многоугольник не выразить, а буфер группы даёт
    /// готовую картинку, которую можно погасить по любой форме.
    pub polygon: Vec<Point<ScaledPixels>>,
    /// Обратная обрезка: видно то, что СНАРУЖИ многоугольника (кольцо
    /// рамки `corner-shape` — внешний контур минус внутренний).
    pub polygon_inverse: bool,
    /// Маска-изображение (`mask-image`): альфа гасит буфер при композите.
    pub mask: Option<std::sync::Arc<crate::RenderImage>>,
    /// Плитка маски: угол коробки + размер плитки; повторяется по обеим осям.
    pub mask_bounds: Bounds<ScaledPixels>,
    /// Пооосный запрет мощения маски: бит 0 — по x, бит 1 — по y.
    pub mask_once: u32,
    /// Коробка окраски маски (`mask-clip`) в device px; вне её маска пуста.
    pub mask_clip: Option<[f32; 4]>,
    /// KaminIDE patch: плоскость объёмного контекста (`Window::paint_plane`)
    /// — обратная гомография 3×3 (по строкам) «точка кадра → точка буфера»;
    /// композит берёт выборку буфера в H⁻¹·p (перспективно точно).
    pub projection: Option<[f32; 9]>,
    /// Source inputs of a retained plane and their logical-to-device scale.
    pub plane: Option<(std::rc::Rc<dyn crate::PlaneBuild>, f32)>,
    /// KaminIDE patch: куски плоскости после BSP-разреза — свой выпуклый
    /// многоугольник на каждую метку (`PaintSurface::fragment`).
    pub fragments: Vec<Vec<Point<ScaledPixels>>>,
    /// KaminIDE patch: its label, painted under a scroll node, fell outside its own
    /// mask there, so it shows at no offset a scrolled replay accepts (Scene::group_labels).
    pub label_dropped: bool,
    /// Live host property sampled after document recording.
    pub host_quad: Option<crate::HostQuad>,
    /// KaminIDE patch: live composite transform and opacity, sampled after
    /// recording (`Window::paint_live_group`).
    pub live: Option<crate::LiveGroup>,
}

impl PaintGroup {
    /// The group scene to write: copied first while another frame or layer
    /// still holds it (copy on write), so their content stays as drawn.
    pub(crate) fn scene_mut(&mut self) -> &mut Scene {
        if std::rc::Rc::get_mut(&mut self.scene).is_none() {
            self.scene = std::rc::Rc::new(self.scene.copy_finished());
        }
        std::rc::Rc::get_mut(&mut self.scene).expect("unshared after the copy")
    }
}

impl Scene {
    /// The group scene `shared` by value: taken when no one else holds it,
    /// else a copy (`PaintGroup::scene_mut`).
    pub(crate) fn unshared(shared: std::rc::Rc<Scene>) -> Scene {
        std::rc::Rc::try_unwrap(shared).unwrap_or_else(|shared| shared.copy_finished())
    }
}

#[derive(Default)]
#[expect(missing_docs)]
pub struct Scene {
    pub(crate) segment_capture: Option<Box<segments::Capture>>,
    pub(crate) paint_operations: Vec<PaintOperation>,
    /// KaminIDE patch: commands painted under scroll nodes (`scroll_marks`).
    pub(crate) scroll: scroll_marks::ScrollBook,
    /// KaminIDE patch: группы, нарисованные в отдельные буферы.
    ///
    /// Список плоский и упорядочен по зависимости: вложенная группа стоит
    /// раньше объемлющей, поэтому её буфер к моменту сборки объемлющей уже
    /// готов (см. `Window::paint_group`).
    #[doc(hidden)]
    pub groups: Vec<PaintGroup>,
    /// KaminIDE patch: shared by `Rc` with the grafts of scenes that copy or
    /// replay this one (`bounds_tree::Graft`); written through `tree_mut`.
    primitive_bounds: std::rc::Rc<BoundsTree<ScaledPixels>>,
    /// KaminIDE patch: op ranges copied with `replay_shifted` and the frozen
    /// tree indexing each, with the offset of the ops' orders above it, so a
    /// later frame replaying the same range grafts it again.
    blocks: Vec<ReplayedBlock>,
    layer_stack: Vec<DrawOrder>,
    /// KaminIDE patch: bottom-layer primitives painted so far this frame.
    bottom_seq: DrawOrder,
    pub shadows: Vec<Shadow>,
    pub quads: Vec<Quad>,
    pub paths: Vec<Path<ScaledPixels>>,
    pub underlines: Vec<Underline>,
    pub monochrome_sprites: Vec<MonochromeSprite>,
    pub subpixel_sprites: Vec<SubpixelSprite>,
    pub polychrome_sprites: Vec<PolychromeSprite>,
    pub surfaces: Vec<PaintSurface>,
    /// KaminIDE patch: сцена — буфер группы (`Window::paint_group`), а не кадр.
    pub(crate) in_group: bool,
    /// KaminIDE patch: renumber copied group labels by this (group_replay).
    pub(crate) relabel: i32,
    /// KaminIDE patch: подложки `backdrop-filter`, поднятые из группы: буфер
    /// группы рисуется ДО кадра, и копировать подложку в нём не из чего
    /// (filter-effects-2 §3 шаг 1 — «Backdrop Root Image» лежит ПОД
    /// элементом). Кладутся в кадр перед меткой группы.
    pub(crate) hoisted_backdrops: Vec<PaintSurface>,
    /// KaminIDE patch: объёмные контексты (`transform-style: preserve-3d`),
    /// плоскости и метки примитивов — см. `push_depth_context`.
    depth: DepthSort,
    /// KaminIDE patch: ink sinks of retained subtrees open at this point of the
    /// paint (Window::with_ink_sink); each one takes the placed bounds of every
    /// primitive offered to the scene, before culling.
    pub(crate) ink: crate::window::InkSinks,
    /// KaminIDE patch: the open scope of the frame's scope sink (Window::with_ink_scope), 0 if none.
    pub(crate) ink_scope: u32,
    /// Mouse listeners and element state reads declared inert while unseen
    /// (Window::offscreen_inert), counted so ink probes can allow them.
    /// Counters of one frame, 32 bits each: with `ink_scope` the scene (two
    /// in every `Window`) stays the size it had without scopes.
    pub(crate) ink_allowed: (u32, u32),
    /// KaminIDE patch: the frame's damage and retained layers (`SceneBook`).
    pub(crate) book: Box<SceneBook>,
    /// KaminIDE patch: where the boxes painted here lie (`hits`).
    pub(crate) hits: hits::SceneHits,
}

/// KaminIDE patch: what a scene keeps for its damage and its retained layers,
/// behind one box: scenes are held by value in paint frames that recurse with
/// the tree depth (`Window::record_scene`, `with_isolated_scene`), so the
/// scene keeps the size it had with only the damage index boxed.
#[derive(Default)]
pub(crate) struct SceneBook {
    pub(crate) images: image_resources::ImageResources,
    /// KaminIDE patch: the curve nodes its primitives, dormant or drawn, are
    /// clipped by (`CurveId`): held while the scene lives, as `images` hold
    /// the atlas tiles; the last id kept, which most inserts repeat.
    pub(crate) curves: collections::FxHashMap<u32, Curve>,
    pub(crate) last_curve: u32,
    pub(crate) gradients: collections::HashMap<std::sync::Arc<AnalyticGradient>, u32>,
    pub(crate) gradient_values: Vec<std::sync::Arc<AnalyticGradient>>,
    /// Клетки кадра и повреждение против прошлого кадра (`damage`).
    pub(crate) index: damage::DamageIndex,
    /// The box whose own paint is being recorded into a layer.
    pub(crate) open_box: Option<OpenBox>,
    /// Retained layers this scene draws (`scene::layer`), in insertion order,
    /// and their indices by order for batching.
    pub(crate) layers: Vec<LayerSlot>,
    pub(crate) layer_order: Vec<u32>,
    /// The sources of the layers recorded into this frame, kept from their
    /// recording to its present (`Scene::keep_layer_source`).
    pub(crate) layer_sources: Vec<std::rc::Rc<SceneLayer>>,
    /// Primitives and layers painted into this scene rather than replayed
    /// from another, and the rectangles written into the replayed layers
    /// since they were last drawn: with no fresh paint, the frame differs
    /// from the one it replays only there (`Scene::damage`).
    pub(crate) fresh: u32,
    pub(crate) layer_damage: Option<Bounds<ScaledPixels>>,
    pub(crate) damage: Option<Option<Bounds<ScaledPixels>>>,
    /// `damage` of a frame that replays the last one but draws effect groups:
    /// it holds only when every group paints the image the group of the same
    /// index painted (`DamageIndex::group_base`), which is known later.
    pub(crate) grouped_damage: Option<Option<Bounds<ScaledPixels>>>,
    /// Union of the placed bounds within their content masks of every
    /// primitive command, kept where a command is added: the bounds of a
    /// layer finished from this scene (`SceneLayer::finish`) without a second
    /// pass over its commands.
    pub(crate) primitive_ink: Option<Bounds<ScaledPixels>>,
    /// The box runs and bindings of a paint record painted while a layer
    /// records (`scene::layer::placed`).
    pub(crate) record_runs: Option<Box<layer::RecordRuns>>,
    /// The box runs painted into a group's scene while a layer records
    /// (`grouped_layer`): `paint_group` hands them to the scene around,
    /// naming the group; `None` outside such a group.
    pub(crate) group_runs: Option<Vec<layer::BoxRange>>,
    /// Where the commands of a scene being placed here land
    /// (`scene::layer::placed`), one entry per placed command.
    pub(crate) placed_map: Option<layer::PlacedMap>,
}

/// KaminIDE patch: сортировка плоскостей объёмного контекста по глубине
/// (css-transforms-2 §3d-transform-rendering: элементы одного контекста
/// рисуются в порядке z, а не в порядке документа).
///
/// Порядок примитива назначается при вставке деревом границ, и ребёнок,
/// нарисованный после фона родителя, иначе под него не ляжет. Каждый
/// примитив контекста помечается плоскостью, а на выходе из корня контекста
/// номера порядка переписываются: плоскости от дальней к ближней (ничья —
/// по документу), внутри плоскости — прежний порядок.
#[derive(Default)]
struct DepthSort {
    contexts: Vec<DepthContext>,
    /// Глубина каждой плоскости кадра (больше — ближе к зрителю).
    planes: Vec<f32>,
    plane_stack: Vec<u32>,
    /// (вид примитива, индекс в его списке, плоскость).
    tags: Vec<(u8, u32, u32)>,
}

struct DepthContext {
    tags_start: usize,
    planes_start: usize,
    /// Плоскость объемлющего контекста, в которую контекст сплющивается.
    outer_plane: Option<u32>,
    plane_depth: usize,
    union: Option<Bounds<ScaledPixels>>,
}

#[expect(missing_docs)]
impl Scene {
    /// KaminIDE patch: начать объёмный контекст.
    pub fn push_depth_context(&mut self) {
        self.paint_operations.push(PaintOperation::StartDepthContext);
        let d = &mut self.depth;
        d.contexts.push(DepthContext {
            tags_start: d.tags.len(),
            planes_start: d.planes.len(),
            outer_plane: d.plane_stack.last().copied(),
            plane_depth: d.plane_stack.len(),
            union: None,
        });
    }

    /// KaminIDE patch: плоскость текущего контекста на глубине `z`; вне
    /// контекста — `false`, и снимать её не нужно.
    pub fn push_depth_plane(&mut self, z: f32) -> bool {
        let d = &mut self.depth;
        if d.contexts.is_empty() {
            return false;
        }
        self.paint_operations.push(PaintOperation::StartDepthPlane(z));
        d.plane_stack.push(d.planes.len() as u32);
        d.planes.push(if z.is_finite() { z } else { 0.0 });
        true
    }

    pub fn pop_depth_plane(&mut self) {
        if self.depth.plane_stack.pop().is_some() {
            self.paint_operations.push(PaintOperation::EndDepthPlane);
        }
    }

    fn primitive_order_mut(&mut self, kind: u8, index: u32) -> Option<&mut DrawOrder> {
        let i = index as usize;
        match kind {
            0 => self.shadows.get_mut(i).map(|p| &mut p.order),
            1 => self.quads.get_mut(i).map(|p| &mut p.order),
            2 => self.paths.get_mut(i).map(|p| &mut p.order),
            3 => self.underlines.get_mut(i).map(|p| &mut p.order),
            4 => self.monochrome_sprites.get_mut(i).map(|p| &mut p.order),
            5 => self.polychrome_sprites.get_mut(i).map(|p| &mut p.order),
            7 => self.subpixel_sprites.get_mut(i).map(|p| &mut p.order),
            _ => self.surfaces.get_mut(i).map(|p| &mut p.order),
        }
    }

    /// KaminIDE patch: закончить объёмный контекст — переписать порядок его
    /// примитивов по глубине плоскостей.
    pub fn pop_depth_context(&mut self) {
        let Some(ctx) = self.depth.contexts.pop() else {
            return;
        };
        self.paint_operations.push(PaintOperation::EndDepthContext);
        self.depth.plane_stack.truncate(ctx.plane_depth);
        let tags: Vec<(u8, u32, u32)> = self.depth.tags[ctx.tags_start..].to_vec();
        if !tags.is_empty() {
            // Ранг плоскости: от дальней к ближней, ничья — по документу.
            let planes = &self.depth.planes;
            let mut ids: Vec<u32> = (ctx.planes_start as u32..planes.len() as u32).collect();
            ids.sort_by(|a, b| {
                let (za, zb) = (planes[*a as usize], planes[*b as usize]);
                za.partial_cmp(&zb)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then(a.cmp(b))
            });
            let mut rank = vec![0u32; planes.len()];
            for (r, id) in ids.iter().enumerate() {
                rank[*id as usize] = r as u32;
            }
            let mut keyed: Vec<(u32, DrawOrder, usize)> = Vec::with_capacity(tags.len());
            for (i, (kind, index, plane)) in tags.iter().enumerate() {
                let old = self.primitive_order_mut(*kind, *index).map_or(0, |o| *o);
                let r = if (*plane as usize) < ctx.planes_start {
                    0
                } else {
                    rank[*plane as usize]
                };
                keyed.push((r, old, i));
            }
            let lo = keyed.iter().map(|k| k.1).min().unwrap_or(1);
            let hi = keyed.iter().map(|k| k.1).max().unwrap_or(1);
            keyed.sort_by_key(|k| (k.0, k.1, k.2));
            let mut next = lo;
            let mut prev: Option<(u32, DrawOrder)> = None;
            for (r, old, i) in &keyed {
                if let Some(p) = prev {
                    if p != (*r, *old) {
                        next += 1;
                    }
                }
                prev = Some((*r, *old));
                let (kind, index, _) = tags[*i];
                if let Some(o) = self.primitive_order_mut(kind, index) {
                    *o = next;
                }
            }
            // Всё, что ляжет поверх контекста позже, обязано получить порядок
            // выше переписанных номеров.
            if next > hi {
                if let Some(u) = ctx.union {
                    self.tree_mut().insert_at_least(u, next / ORDER_STEP + 1);
                }
            }
        }
        match ctx.outer_plane {
            // Вложенный контекст сплющен в плоскость объемлющего.
            Some(outer) => {
                for t in &mut self.depth.tags[ctx.tags_start..] {
                    t.2 = outer;
                }
                if let (Some(u), Some(parent)) = (ctx.union, self.depth.contexts.last_mut()) {
                    parent.union = Some(parent.union.map_or(u, |p| p.union(&u)));
                }
            }
            None => {
                self.depth.tags.truncate(ctx.tags_start);
                if self.depth.contexts.is_empty() {
                    self.depth.planes.clear();
                }
            }
        }
    }

    /// KaminIDE patch: сдвинуть номера групп у меток этой сцены.
    ///
    /// Нужно при переносе вложенных групп в общий список кадра: их номера
    /// были местными, а становятся сквозными.
    pub(crate) fn shift_group_ids(&mut self, base: u32) {
        for surface in self.surfaces.iter_mut().filter(|s| s.group > 0) {
            surface.group += base;
        }
        for operation in &mut self.paint_operations {
            match operation {
                PaintOperation::Primitive(Primitive::Surface(surface)) if surface.group > 0 => surface.group += base,
                // KaminIDE patch: a dormant label names its group as a drawn one does.
                PaintOperation::Dormant(primitive) if matches!(&**primitive, Primitive::Surface(s) if s.group > 0) => {
                    if let Primitive::Surface(surface) = std::rc::Rc::make_mut(primitive) {
                        surface.group += base;
                    }
                }
                _ => {}
            }
        }
    }

    pub fn clear(&mut self) {
        self.book.images.clear();
        self.book.curves.clear();
        self.book.last_curve = 0;
        self.segment_capture = None;
        self.paint_operations.clear();
        self.scroll.clear();
        self.groups.clear();
        match std::rc::Rc::get_mut(&mut self.primitive_bounds) {
            Some(tree) => tree.clear(),
            None => self.primitive_bounds = Default::default(),
        }
        self.blocks.clear();
        self.layer_stack.clear();
        self.bottom_seq = 0;
        self.paths.clear();
        self.shadows.clear();
        self.quads.clear();
        self.book.gradients.clear();
        self.book.gradient_values.clear();
        self.underlines.clear();
        self.monochrome_sprites.clear();
        self.subpixel_sprites.clear();
        self.polychrome_sprites.clear();
        self.surfaces.clear();
        self.book.layers.clear();
        self.book.layer_order.clear();
        self.book.layer_sources.clear();
        self.book.fresh = 0;
        self.book.layer_damage = None;
        self.book.damage = None;
        self.book.grouped_damage = None;
        self.book.primitive_ink = None;
        self.hoisted_backdrops.clear();
        self.depth = DepthSort::default();
        self.ink.clear();
        self.ink_scope = 0;
        self.ink_allowed = (0, 0);
        self.hits.clear();
        self.clear_damage_index();
        crate::window::reset_ink_scopes();
    }

    pub fn len(&self) -> usize {
        self.paint_operations.len()
    }

    pub fn push_layer(&mut self, bounds: Bounds<ScaledPixels>) {
        let order = self.tree_mut().insert(bounds) * ORDER_STEP;
        self.layer_stack.push(order);
        // KaminIDE patch: a layer opened under a scroll node moves with it.
        self.mark_layer(bounds);
        self.paint_operations
            .push(PaintOperation::StartLayer(bounds, order));
    }

    pub fn pop_layer(&mut self) {
        self.layer_stack.pop();
        self.paint_operations.push(PaintOperation::EndLayer);
    }

    /// KaminIDE patch: слой ПОД содержимым кадра, но НАД фоном страницы.
    ///
    /// Порядок примитива берётся из дерева границ с шагом `ORDER_STEP`:
    /// первый вставленный (фон корня во весь кадр) получает `ORDER_STEP`, а
    /// всё, что его перекрывает, — от `2 * ORDER_STEP` и выше. Примитивы слоя
    /// получают порядки `ORDER_STEP + 1, + 2, …` в порядке краски: ПОСЛЕ фона,
    /// но ДО перекрывающего содержимого — ровно место отрицательного
    /// `z-index` из CSS 2.1 §9.9 (шаг 3: над фоном корневого контекста, под
    /// потоком), и порядок документа между ними держится для любых видов
    /// примитивов.
    pub fn push_bottom_layer(&mut self) {
        self.layer_stack.push(BOTTOM_LAYER);
        self.paint_operations.push(PaintOperation::StartBottomLayer);
    }

    pub fn insert_primitive(&mut self, primitive: impl Into<Primitive>) {
        self.book.fresh += 1;
        let mut primitive = primitive.into();
        if let Some(&curve) = primitive.corner_clip() {
            self.keep_curve(curve);
        }
        let placed_bounds = placed_bounds(&primitive);
        // KaminIDE patch: ink of open retained subtrees, culled or not.
        crate::window::ink_add(&self.ink, self.ink_scope, placed_bounds);
        crate::window::scoped_ink(self.ink_scope, |sink| sink.add_in(self.ink_scope, placed_bounds));
        // KaminIDE patch: under a scroll node, drawn with own mask ∩ chain.
        let ordered = match self.scroll.open {
            Some((node, chain)) => match self.mark_scrolled(&mut primitive, node, chain) {
                Some(ordered) => Some(ordered),
                None => return,
            },
            None => None,
        };
        let clipped_bounds = placed_bounds.intersect(&primitive.content_mask().bounds);

        if clipped_bounds.is_empty() {
            return;
        }
        // KaminIDE patch: a record keeps the pivot of what it paints unmarked.
        if ordered.is_none() {
            self.note_record_pivot(&primitive);
        }
        self.add_primitive_ink(clipped_bounds);

        let order = match self.layer_stack.last().copied() {
            // Above the root background (tree order 1), below everything that
            // overlaps it, in paint order.
            Some(BOTTOM_LAYER) => {
                self.bottom_seq = (self.bottom_seq + 1).min(ORDER_STEP - 1);
                ORDER_STEP + self.bottom_seq
            }
            Some(o) => o,
            None =>self.tree_mut().insert(ordered.unwrap_or(clipped_bounds)) * ORDER_STEP,
        };
        match &mut primitive {
            Primitive::Shadow(shadow) => {
                shadow.order = order;
                self.shadows.push(*shadow);
            }
            Primitive::Gradient(p) => {
                p.quad.order = order;
                self.register_gradient(p);
                self.quads.push(p.quad);
            }
            Primitive::Quad(quad) => {
                quad.order = order;
                self.quads.push(*quad);
            }
            Primitive::Path(path) => {
                path.order = order;
                path.id = PathId(self.paths.len());
                self.paths.push(path.clone());
            }
            Primitive::Underline(underline) => {
                underline.order = order;
                self.underlines.push(*underline);
            }
            Primitive::MonochromeSprite(sprite) => {
                sprite.order = order;
                self.monochrome_sprites.push(*sprite);
            }
            Primitive::SubpixelSprite(sprite) => {
                sprite.order = order;
                self.subpixel_sprites.push(*sprite);
            }
            Primitive::PolychromeSprite(sprite) => {
                sprite.order = order;
                self.polychrome_sprites.push(*sprite);
            }
            Primitive::Surface(surface) => {
                surface.order = order;
                self.surfaces.push(surface.clone());
            }
        }
        if let Some(&plane) = self.depth.plane_stack.last() {
            let (kind, index) = match &primitive {
                Primitive::Shadow(_) => (0, self.shadows.len() - 1),
                Primitive::Quad(_) | Primitive::Gradient(_) => (1, self.quads.len() - 1),
                Primitive::Path(_) => (2, self.paths.len() - 1),
                Primitive::Underline(_) => (3, self.underlines.len() - 1),
                Primitive::MonochromeSprite(_) => (4, self.monochrome_sprites.len() - 1),
                Primitive::PolychromeSprite(_) => (5, self.polychrome_sprites.len() - 1),
                Primitive::Surface(_) => (6, self.surfaces.len() - 1),
                Primitive::SubpixelSprite(_) => (7, self.subpixel_sprites.len() - 1),
            };
            self.depth.tags.push((kind, index as u32, plane));
            if let Some(ctx) = self.depth.contexts.last_mut() {
                ctx.union = Some(ctx.union.map_or(clipped_bounds, |u| u.union(&clipped_bounds)));
            }
        }
        self.paint_operations
            .push(PaintOperation::Primitive(primitive));
        if let Some(capture) = self.segment_capture.as_mut() {
            capture.primitive();
        }
    }

    /// KaminIDE patch: the bounds tree, copied first if a graft shares it.
    fn tree_mut(&mut self) -> &mut BoundsTree<ScaledPixels> {
        std::rc::Rc::make_mut(&mut self.primitive_bounds)
    }

    /// KaminIDE patch: finish a scene that will not be painted into again
    /// (a paint record): its bounds tree is shared by the grafts of the scenes
    /// that copy it and can outlive the record, so it drops its spare
    /// capacity (`BoundsTree::freeze`). A frame scene keeps its capacity for
    /// the next frame and is finished with `finish` alone.
    pub(crate) fn finish_frozen(&mut self) {
        self.finish();
        if let Some(tree) = std::rc::Rc::get_mut(&mut self.primitive_bounds) {
            tree.freeze();
        }
    }

    /// KaminIDE patch: finish a frame. Its bounds tree only orders inserts
    /// into this frame (a later frame replays from `blocks`), so the grafts it
    /// holds are released now rather than at the next `clear`: the trees of
    /// paint records that died during the frame die with them, as when every
    /// primitive was inserted (the capacity stays for the next frame).
    pub(crate) fn finish_frame(&mut self) {
        self.finish();
        match std::rc::Rc::get_mut(&mut self.primitive_bounds) {
            Some(tree) => tree.clear(),
            None => self.primitive_bounds = Default::default(),
        }
    }

    /// Copy `range` of an earlier scene (the rendered frame) into this one.
    ///
    /// KaminIDE patch: a range copied the same way into that scene grafts the
    /// frozen tree it was indexed with; another range is indexed once by a
    /// packed tree (`BoundsTree::packed`) instead of one insert per primitive.
    pub fn replay(&mut self, range: Range<usize>, prev_scene: &Scene) {
        self.replay_boxes(range, None, prev_scene);
    }

    /// KaminIDE patch: `replay` of the paint of a range of boxes, which owns
    /// the hit entries between its edges `hits` (`PaintIndex::hit_index`): an
    /// entry of a box that paints no command stands before the command after
    /// the range, as the entry of the next box does.
    pub(crate) fn replay_boxes(&mut self, range: Range<usize>, hits: Option<Range<hits::Edge>>, prev_scene: &Scene) {
        let landed = self.paint_operations.len();
        self.scroll.raise = 0;
        let place = self.hit_place();
        let hits = hits.unwrap_or_else(|| prev_scene.command_edges(&range));
        self.hits.append_boxes(&prev_scene.hits, hits, landed, place);
        self.replay_unmarked(range.clone(), prev_scene);
        self.copy_scroll_marks(prev_scene, range, landed);
    }

    /// KaminIDE patch: the edges (`hits::Edge`) of the hit entries commands
    /// `range` of this finished scene own when no box edges are known: a
    /// range to the scene's end owns the entries standing after its last
    /// command too (a whole scene copied owns all of its entries).
    pub(crate) fn command_edges(&self, range: &Range<usize>) -> Range<hits::Edge> {
        let tail = if range.end >= self.paint_operations.len() { u32::MAX } else { 0 };
        (range.start as u32, 0)..(range.end as u32, tail)
    }

    fn replay_unmarked(&mut self, range: Range<usize>, prev_scene: &Scene) {
        let operations = &prev_scene.paint_operations[range.clone()];
        // A block whose borrowed tree died with its record is packed again.
        let source = prev_scene
            .blocks
            .iter()
            .find(|block| block.ops == range)
            .and_then(|block| match &block.index {
                BlockIndex::Empty => Some(ReplaySource::Graft(None, false)),
                BlockIndex::Owned(graft) => Some(ReplaySource::Graft(Some(graft.clone()), true)),
                BlockIndex::Shared(graft) => {
                    graft.upgrade().map(|graft| ReplaySource::Graft(Some(graft), false))
                }
            })
            .unwrap_or(ReplaySource::Pack);
        if !self.replay_shifted(operations, source, &prev_scene.book.images, |_| true) {
            for operation in operations {
                self.replay_image_operation(operation.clone(), &prev_scene.book.images);
            }
        }
    }

    /// KaminIDE patch: copy every command of a finished, isolated `scene`
    /// (a paint record or its copy) into this one, grafting its tree.
    pub(crate) fn replay_record(&mut self, scene: &Scene) {
        let graft = crate::bounds_tree::Graft::new(scene.primitive_bounds.clone(), Point::default(), None, 0);
        let source = ReplaySource::Graft(graft, false);
        // KaminIDE patch: under a scroll node, what the record marked under it.
        let restored = self.scroll.open.and_then(|(node, _)| scene.unscrolled_under(node));
        let operations = restored.as_deref().unwrap_or(&scene.paint_operations);        if let Some(list) = scene.hits.sealed() {
            let (at, place) = (self.paint_operations.len(), self.hit_place());
            self.hits.append_list(list, at, place);
        }
        self.copying_pivots(scene, Point::default(), |this| {
            if !this.replay_shifted(operations, source, &scene.book.images, |_| true) {
                for operation in operations {
                    this.replay_image_operation(operation.clone(), &scene.book.images);
                }
            }
        });
    }

    /// KaminIDE patch: `replay` of `range` of the rendered `prev_scene` moved
    /// by `offset` and clipped by `clip` (`Window::replay_retained_paint_moved`):
    /// commands are placed as `replay_placed` places a record's, and indexed
    /// by a tree packed from their new places, each primitive drawn through
    /// the rounded clip of where it lands (`ScrollBook::place`, `Scene::landing`).
    /// The range owns the hit entries between its edges `hits`.
    pub(crate) fn replay_moved(
        &mut self,
        range: Range<usize>,
        hits: Range<hits::Edge>,
        prev_scene: &Scene,
        offset: Point<ScaledPixels>,
        clip: Bounds<ScaledPixels>,
    ) {
        let place = hits::Place { offset, clip: Some(clip), ..self.hit_place() };
        self.hits.append_boxes(&prev_scene.hits, hits, self.paint_operations.len(), place);
        // KaminIDE patch: what a scroll node kept, with its own masks.
        let mut operations = prev_scene.unscrolled(range);
        operations.retain_mut(|operation| match operation {
            PaintOperation::Primitive(primitive) => {
                record::geometry::primitive(primitive, offset, Some(clip));
                !placed_bounds(primitive)
                    .intersect(&primitive.content_mask().bounds)
                    .is_empty()
            }
            PaintOperation::StartLayer(bounds, _) => {
                *bounds = record::geometry::bounds(*bounds, offset);
                true
            }
            // KaminIDE patch: a moved copy is not a scroll step; its primitives
            // stay as drawn, unmarked, so a scrolled replay builds instead.
            PaintOperation::Reservoir(_) => false,
            _ => true,
        });
        if !self.replay_shifted(&operations, ReplaySource::Pack, &prev_scene.book.images, |_| true) {
            for operation in operations {
                self.replay_image_operation(operation, &prev_scene.book.images);
            }
        }
    }
    /// KaminIDE patch: `replay_record` of `scene.copy_record(offset, clip)`
    /// without the intermediate copy: every command is placed (moved by
    /// `offset`, clipped by `clip`; primitives clipped away are dropped as
    /// `copy_grafted` drops them) and appended here in one pass, and the
    /// record's tree is grafted through the same offset and clip. The orders
    /// and the index are those of the two-step path (a graft of a graft
    /// collapses into one), and the copy's `finish` sort is not observable,
    /// since this scene sorts at its own `finish`. `false` (nothing written)
    /// when the record has paint groups or hoisted backdrops, which need the
    /// intermediate scene for `Window::adopt_scene`, or when the commands or
    /// this scene's open state need the per-primitive replay.
    pub(crate) fn replay_placed(
        &mut self,
        scene: &Scene,
        offset: Point<ScaledPixels>,
        clip: Option<Bounds<ScaledPixels>>,
    ) -> bool {
        // A layer is drawn where it was recorded: it cannot be moved.
        if !scene.groups.is_empty() || !scene.hoisted_backdrops.is_empty() || !scene.book.layers.is_empty() {
            return false;
        }
        let graft = crate::bounds_tree::Graft::new(scene.primitive_bounds.clone(), offset, clip, 0);
        let source = ReplaySource::Graft(graft, false);
        // KaminIDE patch: under a scroll node, what the record marked under it.
        let restored = self.scroll.open.and_then(|(node, _)| scene.unscrolled_under(node));
        let operations = restored.as_deref().unwrap_or(&scene.paint_operations);
        let (landed, place) = (self.paint_operations.len(), hits::Place { offset, clip, ..self.hit_place() });
        let placed = self.copying_pivots(scene, offset, |this| this.replay_shifted(operations, source, &scene.book.images, |operation| match operation {
            PaintOperation::Primitive(primitive) => {
                record::geometry::primitive(primitive, offset, clip);
                !placed_bounds(primitive)
                    .intersect(&primitive.content_mask().bounds)
                    .is_empty()
            }
            PaintOperation::StartLayer(bounds, _) => {
                *bounds = record::geometry::bounds(*bounds, offset);
                true
            }
            // KaminIDE patch: a moved copy is not a scroll step; its primitives
            // stay as drawn, unmarked, so a scrolled replay builds instead.
            PaintOperation::Reservoir(_) => false,
            _ => true,
        }));        if placed && let Some(list) = scene.hits.sealed() {
            self.hits.append_list(list, landed, place);
        }
        placed
    }

    /// KaminIDE patch: whether every order in `operations` comes from the
    /// bounds tree (no bottom layer, no 3D depth sort) and layers are closed,
    /// so the commands keep their relative orders under one shift.
    fn shiftable(operations: &[PaintOperation]) -> bool {
        let mut layers = 0usize;
        for operation in operations {
            match operation {
                PaintOperation::Primitive(_)
                | PaintOperation::Layer(_)
                | PaintOperation::Dormant(_)
                | PaintOperation::Reservoir(_) => {}
                PaintOperation::StartLayer(..) => layers += 1,
                PaintOperation::EndLayer => match layers.checked_sub(1) {
                    Some(open) => layers = open,
                    None => return false,
                },
                PaintOperation::StartBottomLayer
                | PaintOperation::StartDepthContext
                | PaintOperation::EndDepthContext
                | PaintOperation::StartDepthPlane(_)
                | PaintOperation::EndDepthPlane => return false,
            }
        }
        layers == 0
    }

    /// KaminIDE patch: the rectangles the bounds tree held for `operations`
    /// when they were painted, packed into a tree (`shiftable` commands only):
    /// layer bounds and primitives outside layers, as inserted.
    fn packed(operations: &[PaintOperation]) -> BoundsTree<ScaledPixels> {
        let mut rects = Vec::new();
        let mut layers = 0usize;
        for operation in operations {
            match operation {
                PaintOperation::StartLayer(bounds, order) => {
                    if layers == 0 {
                        rects.push((*bounds, order / ORDER_STEP));
                    }
                    layers += 1;
                }
                PaintOperation::EndLayer => layers -= 1,
                PaintOperation::Primitive(primitive) if layers == 0 => {
                    let clipped = placed_bounds(primitive).intersect(&primitive.content_mask().bounds);
                    if !clipped.is_empty() {
                        rects.push((clipped, primitive.order() / ORDER_STEP));
                    }
                }
                PaintOperation::Layer(layer) if layers == 0 => {
                    rects.push((layer.bounds, layer.order / ORDER_STEP));
                }
                _ => {}
            }
        }
        BoundsTree::packed(rects, |coordinate| coordinate.0)
    }

    /// KaminIDE patch: copy `operations` with their recorded orders, raised
    /// above everything earlier they overlap, and graft the tree that indexed
    /// them (`source`: the graft of that tree, or a tree packed from the
    /// commands). Every order keeps the
    /// overlap rule of `insert_primitive` (later and overlapping means
    /// higher), so the frame draws the same pixels, and later inserts see the
    /// copied rectangles exactly through the graft. `false` when the commands
    /// or this scene's open state need the per-primitive replay.
    ///
    /// The block remembering the copy for a later frame (`replay`) shares
    /// only a tree this scene made (a packed one, or one inherited from such a
    /// block); a borrowed tree (a paint record's) is remembered weakly, so the
    /// rendered frame does not keep a record's index alive after the record.
    fn replay_shifted(
        &mut self,
        operations: &[PaintOperation],
        source: ReplaySource,
        images: &image_resources::ImageResources,
        mut place: impl FnMut(&mut PaintOperation) -> bool,
    ) -> bool {
        if !self.layer_stack.is_empty()
            || !self.depth.contexts.is_empty()
            || !self.depth.plane_stack.is_empty()
            || !Self::shiftable(operations)
        {
            return false;
        }
        let (graft, owned) = match source {
            ReplaySource::Graft(graft, owned) => (graft, owned),
            ReplaySource::Pack => {
                let mut packed = Self::packed(operations);
                packed.freeze();
                let tree = std::rc::Rc::new(packed);
                (crate::bounds_tree::Graft::new(tree, Point::default(), None, 0), true)
            }
        };
        let mut raise = 0;
        let graft = graft.map(|mut graft| {
            raise = self.tree_mut().min_raise(&graft);
            graft.raise(raise);
            graft
        });
        let shift = raise * ORDER_STEP;
        // KaminIDE patch: dormant primitives take it when they wake.
        self.scroll.raise = shift;
        let start = self.paint_operations.len();
        let mut ink: Option<Bounds<ScaledPixels>> = None;
        let mut copied = 0;
        // No `reserve(operations.len())`: `place` may drop most commands (a
        // clipped record copies only what is visible), and a frame keeps its
        // capacity for the next frame, so a reservation for every recorded
        // command would stay as dead capacity in both frames.
        for (index, operation) in operations.iter().enumerate() {
            let mut operation = operation.clone();
            // KaminIDE patch: the mark of a node the record opened inside itself.
            let carried = self.carried(index);
            let shown = place(&mut operation);
            // KaminIDE patch: placed, it lands here (`Scene::landing`): drawn
            // through the rounded clip of the place it lands in.
            let mut operation = self.landing(operation);
            let carried = match carried {
                Some(mark) => match self.carried_landing(&mut operation, mark, shown, index) {
                    Some(mark) => Some(mark),
                    None => {
                        layer::PlacedMap::skip(&mut self.book.placed_map);
                        self.land_gone();
                        continue;
                    }
                },
                None if !shown => {
                    layer::PlacedMap::skip(&mut self.book.placed_map);
                    self.land_carried(None, None, shift);
                    continue;
                }
                None => None,
            };
            // KaminIDE patch: a moved copy builds its matrices from the moved pivots.
            if let PaintOperation::Primitive(primitive) = &mut operation
                && self.scroll.open.is_none()
                && carried.is_none()
            {
                self.copied_pivot(primitive, index, false);
            }
            // KaminIDE patch: a copy landing under a scroll node is marked
            // there, ordered by its own mask, dormant where the chain hides it.
            if carried.is_none() && self.scroll.open.is_some() && self.mark_copied(&mut operation, shift, index) {
                let at = self.paint_operations.len();
                layer::PlacedMap::land(&mut self.book.placed_map, at, None);
                self.keep_curves_of(&operation);
                self.paint_operations.push(operation);
                self.land_carried(Some(at), None, shift);
                continue;
            }
            let mut quad = None;
            match &mut operation {
                PaintOperation::Primitive(primitive) => {
                    let placed = placed_bounds(primitive);
                    if !self.ink.is_empty() || self.ink_scope != 0 {
                        ink = Some(ink.map_or(placed, |ink| ink.union(&placed)));
                    }
                    self.add_primitive_ink(placed.intersect(&primitive.content_mask().bounds));
                    *primitive.order_mut() += shift;
                    if matches!(primitive, Primitive::Quad(_)) {
                        quad = Some(self.quads.len());
                    }
                    self.copy_image(primitive, images);
                    self.push_ordered(primitive);
                    copied += 1;
                    if let Some(capture) = self.segment_capture.as_mut() {
                        capture.primitive();
                    }
                }
                PaintOperation::StartLayer(_, order) => *order += shift,
                // KaminIDE patch: the primitives a reservoir draws next take it too.
                PaintOperation::Reservoir(reservoir) => reservoir.raised += shift,
                PaintOperation::Layer(layer) => {
                    if !self.ink.is_empty() || self.ink_scope != 0 {
                        ink = Some(ink.map_or(layer.bounds, |ink| ink.union(&layer.bounds)));
                    }
                    layer.order += shift;
                    if !self.push_layer_slot(layer) {
                        layer::PlacedMap::skip(&mut self.book.placed_map);
                        self.land_carried(None, None, shift);
                        continue;
                    }
                }
                _ => {}
            }
            let at = self.paint_operations.len();
            layer::PlacedMap::land(&mut self.book.placed_map, at, quad);
            self.keep_curves_of(&operation);
            self.paint_operations.push(operation);
            self.land_carried(Some(at), carried, shift);
        }
        Self::count_copied(copied);
        if let Some(ink) = ink {
            crate::window::ink_add(&self.ink, self.ink_scope, ink);
            crate::window::scoped_ink(self.ink_scope, |sink| sink.add_in(self.ink_scope, ink));
        }
        let index = match graft {
            None => BlockIndex::Empty,
            Some(graft) => {
                let index = if owned {
                    BlockIndex::Owned(graft.clone())
                } else {
                    BlockIndex::Shared(graft.downgrade())
                };
                self.tree_mut().insert_graft(graft);
                index
            }
        };
        self.blocks.push(ReplayedBlock {
            ops: start..self.paint_operations.len(),
            index,
        });
        true
    }

    /// KaminIDE patch: room in the command and primitive lists for as many as
    /// `other` holds (a recording of content painted before).
    pub(crate) fn reserve_like(&mut self, other: &Scene) {
        self.paint_operations.reserve_exact(other.paint_operations.len());
        self.shadows.reserve_exact(other.shadows.len());
        self.quads.reserve_exact(other.quads.len());
        self.paths.reserve_exact(other.paths.len());
        self.underlines.reserve_exact(other.underlines.len());
        self.monochrome_sprites.reserve_exact(other.monochrome_sprites.len());
        self.subpixel_sprites.reserve_exact(other.subpixel_sprites.len());
        self.polychrome_sprites.reserve_exact(other.polychrome_sprites.len());
        self.surfaces.reserve_exact(other.surfaces.len());
    }

    /// KaminIDE patch: whether the scene draws anything: a command (a
    /// primitive, a nested composite, a layer) or a hoisted backdrop.
    pub(crate) fn paints(&self) -> bool {
        !self.paint_operations.is_empty() || !self.hoisted_backdrops.is_empty()
    }

    /// KaminIDE patch: count the clipped bounds of a primitive command added
    /// to this scene in `primitive_ink`; empty bounds paint nothing.
    fn add_primitive_ink(&mut self, clipped: Bounds<ScaledPixels>) {
        if !clipped.is_empty() {
            self.book.primitive_ink = Some(self.book.primitive_ink.map_or(clipped, |u| u.union(&clipped)));
        }
    }

    /// KaminIDE patch: add an ordered primitive to its kind's list.
    fn push_ordered(&mut self, primitive: &mut Primitive) {
        if let Some(&curve) = primitive.corner_clip() {
            self.keep_curve(curve);
        }
        match primitive {
            Primitive::Shadow(shadow) => self.shadows.push(*shadow),
            Primitive::Quad(quad) => self.quads.push(*quad),
            Primitive::Gradient(p) => {
                self.register_gradient(p);
                self.quads.push(p.quad);
            }
            Primitive::Path(path) => {
                path.id = PathId(self.paths.len());
                self.paths.push(path.clone());
            }
            Primitive::Underline(underline) => self.underlines.push(*underline),
            Primitive::MonochromeSprite(sprite) => self.monochrome_sprites.push(*sprite),
            Primitive::SubpixelSprite(sprite) => self.subpixel_sprites.push(*sprite),
            Primitive::PolychromeSprite(sprite) => self.polychrome_sprites.push(*sprite),
            Primitive::Surface(surface) => self.surfaces.push(surface.clone()),
        }
    }

    /// KaminIDE patch: a copy of every command of this finished scene moved
    /// by `offset` and clipped by `clip`, with the recorded orders, indexed by
    /// a graft of this scene's tree. Primitives clipped away are dropped as
    /// `insert_primitive` drops them.
    pub(crate) fn copy_grafted(
        &self,
        offset: Point<ScaledPixels>,
        clip: Option<Bounds<ScaledPixels>>,
        mut place: impl FnMut(&mut PaintOperation),
    ) -> Self {
        // Layers are recorded only in the root environment, never in a record.
        debug_assert!(self.book.layers.is_empty(), "a paint record with a scene layer");
        let mut scene = Self { in_group: self.in_group, ..Self::default() };
        // Without an output clip every command is kept (a composition
        // group's copy, which the frame keeps): reserve exactly. With one,
        // most may be dropped, so grow by the kept ones.
        if clip.is_none() {
            scene.paint_operations.reserve_exact(self.paint_operations.len());
        }
        // KaminIDE patch: the copy keeps the scroll marks of what it keeps,
        // moved and clipped as the commands are, so a copy placed under the
        // node gives them back (`unscrolled_under`).
        let mut marks = self.scroll.marks.iter().peekable();
        let mut unmarked = self.scroll.pivots.iter().peekable();
        for (at, operation) in self.paint_operations.iter().enumerate() {
            let mark = marks.next_if(|mark| mark.op as usize == at);
            let mut operation = operation.clone();
            place(&mut operation);
            // A placed primitive takes the matrix its moved pivot builds, the
            // bits a fresh paint there builds; a dormant one keeps its own.
            let dormant = matches!(operation, PaintOperation::Dormant(_));
            let own_pivot = unmarked.next_if(|(op, _)| *op as usize == at).map(|(_, pivot)| pivot);
            let pivot = match mark.and_then(|mark| mark.pivot.as_ref()).or(own_pivot) {
                Some(pivot) if !dormant && offset != Point::default() => Some(std::rc::Rc::new(pivot.moved(offset))),
                pivot => pivot.cloned(),
            };
            if let (PaintOperation::Primitive(primitive), Some(pivot)) = (&mut operation, &pivot) {
                scroll_marks::pivots::set_matrix(primitive, pivot.matrix());
            }
            if let PaintOperation::Primitive(primitive) = &mut operation {
                let clipped = placed_bounds(primitive).intersect(&primitive.content_mask().bounds);
                if clipped.is_empty() {
                    continue;
                }
                scene.add_primitive_ink(clipped);
                scene.copy_image(primitive, &self.book.images);
                scene.push_ordered(primitive);
            }
            if let Some(mark) = mark {
                let moved = |bounds| {
                    let bounds = record::geometry::bounds(bounds, offset);
                    clip.map_or(bounds, |clip| bounds.intersect(&clip))
                };
                // A dormant command was not placed: its mark carries the shift.
                let shift = if dormant { mark.moved + offset } else { mark.moved };
                let op = scene.paint_operations.len() as u32;
                scene.scroll.marks.push(scroll_marks::ScrollMark {
                    op,
                    own: moved(mark.own),
                    placed: record::geometry::bounds(mark.placed, offset),
                    moved: shift,
                    pivot,
                    ..*mark
                });
            } else if let Some(pivot) = pivot {
                scene.scroll.pivots.push((scene.paint_operations.len() as u32, pivot));
            }
            scene.keep_curves_of(&operation);
            scene.paint_operations.push(operation);
        }
        if let Some(graft) =
            crate::bounds_tree::Graft::new(self.primitive_bounds.clone(), offset, clip, 0)
        {
            scene.tree_mut().insert_graft(graft);
        }
        scene.tree_mut().freeze();
        // KaminIDE patch: the copy names this scene's entries, placed.
        if let Some(list) = self.hits.sealed() {
            scene.hits.append_list(list, 0, hits::Place { offset, clip, ..hits::Place::default() });
        }
        scene.hits.seal();
        scene
    }

    fn replay_operation(&mut self, operation: PaintOperation) {
        match operation {
            PaintOperation::Primitive(primitive) => {
                Self::count_copied(1);
                let fresh = self.book.fresh;
                self.insert_primitive(primitive);
                self.book.fresh = fresh;
            }
            PaintOperation::Layer(layer) => {
                if let Some(cell) = layer.cell.upgrade() {
                    let (fresh, damage) = (self.book.fresh, cell.damage.take());
                    self.insert_layer(&LayerHandle(cell), layer.bounds);
                    self.book.fresh = fresh;
                    if let Some(rect) = damage {
                        self.book.layer_damage = Some(self.book.layer_damage.map_or(rect, |d| d.union(&rect)));
                    }
                }
            }
            PaintOperation::StartLayer(bounds, _) => self.push_layer(bounds),
            PaintOperation::StartBottomLayer => self.push_bottom_layer(),
            PaintOperation::EndLayer => self.pop_layer(),
            PaintOperation::StartDepthContext => self.push_depth_context(),
            PaintOperation::EndDepthContext => self.pop_depth_context(),
            PaintOperation::StartDepthPlane(z) => { self.push_depth_plane(z); }
            PaintOperation::EndDepthPlane => self.pop_depth_plane(),
            // KaminIDE patch: kept as it is, not drawn.
            operation @ (PaintOperation::Dormant(_) | PaintOperation::Reservoir(_)) => {
                self.keep_curves_of(&operation);
                self.paint_operations.push(operation);
            }
        }
    }

    pub fn finish(&mut self) {
        self.shadows.sort_by_key(|shadow| shadow.order);
        self.quads.sort_by_key(|quad| quad.order);
        self.paths.sort_by_key(|path| path.order);
        self.underlines.sort_by_key(|underline| underline.order);
        // KaminIDE patch: sprites of one order keep their paint order (a stable
        // sort), as quads do. Upstream also sorted them by atlas tile id, so two
        // overlapping glyphs of one text run blended in the order the atlas
        // happened to number their tiles: the same text with tiles made by
        // another font instance or in another frame differed by a code.
        self.monochrome_sprites.sort_by_key(|sprite| sprite.order);
        self.subpixel_sprites.sort_by_key(|sprite| sprite.order);
        self.polychrome_sprites.sort_by_key(|sprite| sprite.order);
        self.surfaces.sort_by_key(|surface| surface.order);
        self.finish_layers();
        self.hits.seal();
        #[cfg(debug_assertions)]
        debug_assert!(self.holds_its_curves(), "a command names a curve node its scene does not hold");
    }

    /// KaminIDE patch: the class flags of a hit entry painted now
    /// (`hits::class_of`): in the bottom layer, or the box the host names
    /// its root (`root`: the root element, whose background the bottom
    /// layer lies above, CSS 2.1 Appendix E).
    pub(crate) fn hit_flags(&self, root: bool) -> u32 {
        if self.layer_stack.last() == Some(&BOTTOM_LAYER) {
            hits::BOTTOM
        } else if root {
            hits::ROOT
        } else {
            0
        }
    }

    /// KaminIDE patch: the place of entries copied here now: in the bottom
    /// layer when one is open.
    fn hit_place(&self) -> hits::Place {
        hits::Place { bottom: self.layer_stack.last() == Some(&BOTTOM_LAYER), ..Default::default() }
    }

    /// KaminIDE patch: the entries of a scene composited here as one result
    /// (a group, a plane), landed before command `at`, seen through
    /// `projection` when the result is a 3D plane.
    pub(crate) fn adopt_hits(&mut self, list: &std::rc::Rc<hits::HitList>, at: usize, projection: Option<hits::PlaneMap>) {
        let place = hits::Place { projection, ..self.hit_place() };
        self.hits.append_list(list, at, place);
    }

    /// KaminIDE patch: the entries of a plane of a 3D rendering context
    /// (`Window::paint_plane_context`): `adopt_hits` ordered among the
    /// context's planes, which share `seq`, by `depth` at the point.
    pub(crate) fn adopt_plane_hits(&mut self, list: &std::rc::Rc<hits::HitList>, at: usize, projection: Option<hits::PlaneMap>, depth: Option<hits::Depth>, seq: u32) {
        let place = hits::Place { projection, depth, ..self.hit_place() };
        self.hits.append_plane(list, at, place, seq);
    }

    /// KaminIDE patch: record one hit entry painted now (`Window::record_hit`).
    pub(crate) fn push_hit(&mut self, space: u64, scale: f32, mut entry: hits::HitEntry, root: bool, side: Option<hits::HitSide>, node: Option<hits::HitNode>) {
        entry.at = self.paint_operations.len() as u32;
        entry.aux |= self.hit_flags(root);
        // In a segment capture the entry goes where its box's routes go.
        if let Some(capture) = self.segment_capture.as_mut() {
            capture.hit();
        }
        self.hits.push(space, scale, entry, side, node);
    }

    #[cfg_attr(
        all(
            any(target_os = "linux", target_os = "freebsd"),
            not(any(feature = "x11", feature = "wayland"))
        ),
        allow(dead_code)
    )]
    pub fn batches(&self) -> impl Iterator<Item = PrimitiveBatch> + '_ {
        BatchIterator {
            shadows_start: 0,
            shadows_iter: self.shadows.iter().peekable(),
            quads_start: 0,
            quads_iter: self.quads.iter().peekable(),
            paths_start: 0,
            paths_iter: self.paths.iter().peekable(),
            underlines_start: 0,
            underlines_iter: self.underlines.iter().peekable(),
            monochrome_sprites_start: 0,
            monochrome_sprites_iter: self.monochrome_sprites.iter().peekable(),
            subpixel_sprites_start: 0,
            subpixel_sprites_iter: self.subpixel_sprites.iter().peekable(),
            polychrome_sprites_start: 0,
            polychrome_sprites_iter: self.polychrome_sprites.iter().peekable(),
            surfaces_start: 0,
            surfaces_iter: self.surfaces.iter().peekable(),
            layers: &self.book.layers,
            layers_iter: self.book.layer_order.iter().peekable(),
        }
    }
}

/// KaminIDE patch: bounds of a primitive at its place on screen (after its
/// transformation), before the content mask.
pub(crate) fn placed_bounds(primitive: &Primitive) -> Bounds<ScaledPixels> {
        // KaminIDE patch: границы примитива ПОСЛЕ трансформации — обход
        // четырёх углов матрицей.
        fn placed_by(
            b: Bounds<ScaledPixels>,
            m: &TransformationMatrix,
        ) -> Bounds<ScaledPixels> {
            let corners = [
                (b.origin.x.0, b.origin.y.0),
                (b.origin.x.0 + b.size.width.0, b.origin.y.0),
                (b.origin.x.0, b.origin.y.0 + b.size.height.0),
                (
                    b.origin.x.0 + b.size.width.0,
                    b.origin.y.0 + b.size.height.0,
                ),
            ];
            let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
            for (x, y) in corners {
                let tx = m.translation[0] + m.rotation_scale[0][0] * x + m.rotation_scale[0][1] * y;
                let ty = m.translation[1] + m.rotation_scale[1][0] * x + m.rotation_scale[1][1] * y;
                x0 = x0.min(tx);
                y0 = y0.min(ty);
                x1 = x1.max(tx);
                y1 = y1.max(ty);
            }
            Bounds {
                origin: point(ScaledPixels(x0), ScaledPixels(y0)),
                size: crate::Size {
                    width: ScaledPixels(x1 - x0),
                    height: ScaledPixels(y1 - y0),
                },
            }
        }
        // KaminIDE patch: порядок и обрезка считаются по МЕСТУ НА ЭКРАНЕ.
        // У спрайта с трансформацией (повёрнутый текст) границы хранятся
        // ДО-трансформными — дерево границ видело глиф в чужой клетке, и фон
        // соседа получал порядок ПОВЕРХ глифа (table-cell-align-005: с
        // третьей ортогональной ячейки текст пропадал под градиентом).
        // Квад и цветной спрайт с трансформацией — так же (коробка за окном
        // до трансформа выбрасывалась, хотя трансформ возвращал её в окно:
        // `transform-origin`, `transform-table-*`).
        match primitive {
            Primitive::Gradient(p) => placed_by(p.quad.bounds, &p.quad.transformation),
            Primitive::Quad(q) if q.transformation != TransformationMatrix::unit() => {
                placed_by(q.bounds, &q.transformation)
            }
            Primitive::PolychromeSprite(s)
                if s.transformation != TransformationMatrix::unit() =>
            {
                placed_by(s.bounds, &s.transformation)
            }
            // Субпиксельный (ClearType) спрайт upstream — тот же глиф, что и
            // монохромный: границы тоже по месту на экране.
            Primitive::SubpixelSprite(s) if s.transformation != TransformationMatrix::unit() => {
                placed_by(s.bounds, &s.transformation)
            }
            Primitive::MonochromeSprite(s) if s.transformation != TransformationMatrix::unit() => {
                let b = s.bounds;
                let corners = [
                    (b.origin.x.0, b.origin.y.0),
                    (b.origin.x.0 + b.size.width.0, b.origin.y.0),
                    (b.origin.x.0, b.origin.y.0 + b.size.height.0),
                    (
                        b.origin.x.0 + b.size.width.0,
                        b.origin.y.0 + b.size.height.0,
                    ),
                ];
                let m = &s.transformation;
                let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
                for (x, y) in corners {
                    let tx =
                        m.translation[0] + m.rotation_scale[0][0] * x + m.rotation_scale[0][1] * y;
                    let ty =
                        m.translation[1] + m.rotation_scale[1][0] * x + m.rotation_scale[1][1] * y;
                    x0 = x0.min(tx);
                    y0 = y0.min(ty);
                    x1 = x1.max(tx);
                    y1 = y1.max(ty);
                }
                Bounds {
                    origin: point(ScaledPixels(x0), ScaledPixels(y0)),
                    size: crate::Size {
                        width: ScaledPixels(x1 - x0),
                        height: ScaledPixels(y1 - y0),
                    },
                }
            }
            _ => *primitive.bounds(),
        }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Default)]
#[cfg_attr(
    all(
        any(target_os = "linux", target_os = "freebsd"),
        not(any(feature = "x11", feature = "wayland"))
    ),
    allow(dead_code)
)]
pub(crate) enum PrimitiveKind {
    Shadow,
    #[default]
    Quad,
    Path,
    Underline,
    MonochromeSprite,
    SubpixelSprite,
    PolychromeSprite,
    Surface,
    /// KaminIDE patch: a retained layer, one batch each.
    Layer,
}

#[derive(Clone)]
pub(crate) enum PaintOperation {
    Primitive(Primitive),
    /// KaminIDE patch: with the layer's order, so a copy can shift it.
    StartLayer(Bounds<ScaledPixels>, DrawOrder),
    /// KaminIDE patch: начало нижнего слоя (см. `push_bottom_layer`).
    StartBottomLayer,
    EndLayer,
    StartDepthContext,
    EndDepthContext,
    StartDepthPlane(f32),
    EndDepthPlane,
    /// KaminIDE patch: a retained layer (`scene::layer`), ordered like one primitive.
    Layer(LayerOp),
    /// KaminIDE patch: a primitive under a scroll node that its chain hides
    /// now; not drawn, kept for a replay at another offset (`scroll_marks`).
    Dormant(std::rc::Rc<Primitive>),
    /// KaminIDE patch: the primitives of one scroll node kept across frames;
    /// the `drawn` commands after it are the ones it shows now (`scroll_marks`).
    Reservoir(Box<scroll_marks::ReservoirOp>),
}

#[derive(Clone)]
#[expect(missing_docs)]
pub enum Primitive {
    Shadow(Shadow),
    Quad(Quad),
    Gradient(GradientQuad),
    Path(Path<ScaledPixels>),
    Underline(Underline),
    MonochromeSprite(MonochromeSprite),
    SubpixelSprite(SubpixelSprite),
    PolychromeSprite(PolychromeSprite),
    Surface(PaintSurface),
}

#[expect(missing_docs)]
impl Primitive {
    pub fn bounds(&self) -> &Bounds<ScaledPixels> {
        match self {
            Primitive::Shadow(shadow) => &shadow.bounds,
            Primitive::Quad(quad) => &quad.bounds,
            Primitive::Gradient(p) => &p.quad.bounds,
            Primitive::Path(path) => &path.bounds,
            Primitive::Underline(underline) => &underline.bounds,
            Primitive::MonochromeSprite(sprite) => &sprite.bounds,
            Primitive::SubpixelSprite(sprite) => &sprite.bounds,
            Primitive::PolychromeSprite(sprite) => &sprite.bounds,
            Primitive::Surface(surface) => &surface.bounds,
        }
    }

    pub fn content_mask(&self) -> &ContentMask<ScaledPixels> {
        match self {
            Primitive::Shadow(shadow) => &shadow.content_mask,
            Primitive::Quad(quad) => &quad.content_mask,
            Primitive::Gradient(p) => &p.quad.content_mask,
            Primitive::Path(path) => &path.content_mask,
            Primitive::Underline(underline) => &underline.content_mask,
            Primitive::MonochromeSprite(sprite) => &sprite.content_mask,
            Primitive::SubpixelSprite(sprite) => &sprite.content_mask,
            Primitive::PolychromeSprite(sprite) => &sprite.content_mask,
            Primitive::Surface(surface) => &surface.content_mask,
        }
    }

    /// KaminIDE patch: the draw order assigned when it was inserted.
    pub(crate) fn order(&self) -> DrawOrder {
        match self {
            Primitive::Shadow(p) => p.order,
            Primitive::Quad(p) => p.order,
            Primitive::Gradient(p) => p.quad.order,
            Primitive::Path(p) => p.order,
            Primitive::Underline(p) => p.order,
            Primitive::MonochromeSprite(p) => p.order,
            Primitive::SubpixelSprite(p) => p.order,
            Primitive::PolychromeSprite(p) => p.order,
            Primitive::Surface(p) => p.order,
        }
    }

    /// KaminIDE patch: the mask the primitive is drawn with.
    pub(crate) fn content_mask_mut(&mut self) -> &mut ContentMask<ScaledPixels> {
        match self {
            Primitive::Shadow(p) => &mut p.content_mask,
            Primitive::Quad(p) => &mut p.content_mask,
            Primitive::Gradient(p) => &mut p.quad.content_mask,
            Primitive::Path(p) => &mut p.content_mask,
            Primitive::Underline(p) => &mut p.content_mask,
            Primitive::MonochromeSprite(p) => &mut p.content_mask,
            Primitive::SubpixelSprite(p) => &mut p.content_mask,
            Primitive::PolychromeSprite(p) => &mut p.content_mask,
            Primitive::Surface(p) => &mut p.content_mask,
        }
    }

    /// KaminIDE patch: the rounded clip it is drawn through (`CurveId`);
    /// a surface (a backdrop or a group's result) has none.
    pub(crate) fn corner_clip(&self) -> Option<&CurveId> {
        match self {
            Primitive::Shadow(p) => Some(&p.corner_clip),
            Primitive::Quad(p) => Some(&p.corner_clip),
            Primitive::Gradient(p) => Some(&p.quad.corner_clip),
            Primitive::Path(p) => Some(&p.corner_clip),
            Primitive::Underline(p) => Some(&p.corner_clip),
            Primitive::MonochromeSprite(p) => Some(&p.corner_clip),
            Primitive::SubpixelSprite(p) => Some(&p.corner_clip),
            Primitive::PolychromeSprite(p) => Some(&p.corner_clip),
            Primitive::Surface(_) => None,
        }
    }

    pub(crate) fn corner_clip_mut(&mut self) -> Option<&mut CurveId> {
        match self {
            Primitive::Shadow(p) => Some(&mut p.corner_clip),
            Primitive::Quad(p) => Some(&mut p.corner_clip),
            Primitive::Gradient(p) => Some(&mut p.quad.corner_clip),
            Primitive::Path(p) => Some(&mut p.corner_clip),
            Primitive::Underline(p) => Some(&mut p.corner_clip),
            Primitive::MonochromeSprite(p) => Some(&mut p.corner_clip),
            Primitive::SubpixelSprite(p) => Some(&mut p.corner_clip),
            Primitive::PolychromeSprite(p) => Some(&mut p.corner_clip),
            Primitive::Surface(_) => None,
        }
    }

    pub(crate) fn order_mut(&mut self) -> &mut DrawOrder {
        match self {
            Primitive::Shadow(p) => &mut p.order,
            Primitive::Quad(p) => &mut p.order,
            Primitive::Gradient(p) => &mut p.quad.order,
            Primitive::Path(p) => &mut p.order,
            Primitive::Underline(p) => &mut p.order,
            Primitive::MonochromeSprite(p) => &mut p.order,
            Primitive::SubpixelSprite(p) => &mut p.order,
            Primitive::PolychromeSprite(p) => &mut p.order,
            Primitive::Surface(p) => &mut p.order,
        }
    }

    /// KaminIDE patch: the matrix a primitive is drawn through, if it has one.
    pub(crate) fn transformation(&self) -> Option<&TransformationMatrix> {
        match self {
            Primitive::Quad(p) => Some(&p.transformation),
            Primitive::Gradient(p) => Some(&p.quad.transformation),
            Primitive::MonochromeSprite(p) => Some(&p.transformation),
            Primitive::SubpixelSprite(p) => Some(&p.transformation),
            Primitive::PolychromeSprite(p) => Some(&p.transformation),
            Primitive::Shadow(_) | Primitive::Path(_) | Primitive::Underline(_) | Primitive::Surface(_) => None,
        }
    }
}

/// KaminIDE patch: commands copied by `Scene::replay_shifted` and the graft
/// that indexed them (with their orders above the grafted tree's).
struct ReplayedBlock {
    ops: Range<usize>,
    index: BlockIndex,
}

/// KaminIDE patch: the index of a `ReplayedBlock`.
enum BlockIndex {
    /// Nothing of the grafted tree was visible.
    Empty,
    /// A tree this scene made (packed from the commands, or inherited from a
    /// block of the scene it replayed): the block keeps it.
    Owned(crate::bounds_tree::Graft<ScaledPixels>),
    /// A tree owned elsewhere (a paint record's): alive only as long as its
    /// owner, so a frame does not extend a record's lifetime.
    Shared(crate::bounds_tree::WeakGraft<ScaledPixels>),
}

/// KaminIDE patch: how `Scene::replay_shifted` indexes copied commands.
enum ReplaySource {
    /// A tree packed from the commands, owned by this scene.
    Pack,
    /// A graft of the tree that indexed them (`None`: nothing visible) and
    /// whether that tree belongs to the scene the commands come from.
    Graft(Option<crate::bounds_tree::Graft<ScaledPixels>>, bool),
}

#[cfg_attr(
    all(
        any(target_os = "linux", target_os = "freebsd"),
        not(any(feature = "x11", feature = "wayland"))
    ),
    allow(dead_code)
)]
struct BatchIterator<'a> {
    shadows_start: usize,
    shadows_iter: Peekable<slice::Iter<'a, Shadow>>,
    quads_start: usize,
    quads_iter: Peekable<slice::Iter<'a, Quad>>,
    paths_start: usize,
    paths_iter: Peekable<slice::Iter<'a, Path<ScaledPixels>>>,
    underlines_start: usize,
    underlines_iter: Peekable<slice::Iter<'a, Underline>>,
    monochrome_sprites_start: usize,
    monochrome_sprites_iter: Peekable<slice::Iter<'a, MonochromeSprite>>,
    subpixel_sprites_start: usize,
    subpixel_sprites_iter: Peekable<slice::Iter<'a, SubpixelSprite>>,
    polychrome_sprites_start: usize,
    polychrome_sprites_iter: Peekable<slice::Iter<'a, PolychromeSprite>>,
    surfaces_start: usize,
    surfaces_iter: Peekable<slice::Iter<'a, PaintSurface>>,
    layers: &'a [LayerSlot],
    layers_iter: Peekable<slice::Iter<'a, u32>>,
}

impl<'a> Iterator for BatchIterator<'a> {
    type Item = PrimitiveBatch;

    fn next(&mut self) -> Option<Self::Item> {
        let mut orders_and_kinds = [
            (
                self.shadows_iter.peek().map(|s| s.order),
                PrimitiveKind::Shadow,
            ),
            (self.quads_iter.peek().map(|q| q.order), PrimitiveKind::Quad),
            (self.paths_iter.peek().map(|q| q.order), PrimitiveKind::Path),
            (
                self.underlines_iter.peek().map(|u| u.order),
                PrimitiveKind::Underline,
            ),
            (
                self.monochrome_sprites_iter.peek().map(|s| s.order),
                PrimitiveKind::MonochromeSprite,
            ),
            (
                self.subpixel_sprites_iter.peek().map(|s| s.order),
                PrimitiveKind::SubpixelSprite,
            ),
            (
                self.polychrome_sprites_iter.peek().map(|s| s.order),
                PrimitiveKind::PolychromeSprite,
            ),
            (
                self.surfaces_iter.peek().map(|s| s.order),
                PrimitiveKind::Surface,
            ),
            (
                self.layers_iter.peek().map(|&&at| self.layers[at as usize].order),
                PrimitiveKind::Layer,
            ),
        ];
        orders_and_kinds.sort_by_key(|(order, kind)| (order.unwrap_or(u32::MAX), *kind));

        let first = orders_and_kinds[0];
        let second = orders_and_kinds[1];
        let (batch_kind, max_order_and_kind) = if first.0.is_some() {
            (first.1, (second.0.unwrap_or(u32::MAX), second.1))
        } else {
            return None;
        };

        match batch_kind {
            PrimitiveKind::Shadow => {
                let shadows_start = self.shadows_start;
                let mut shadows_end = shadows_start + 1;
                self.shadows_iter.next();
                while self
                    .shadows_iter
                    .next_if(|shadow| (shadow.order, batch_kind) < max_order_and_kind)
                    .is_some()
                {
                    shadows_end += 1;
                }
                self.shadows_start = shadows_end;
                Some(PrimitiveBatch::Shadows(shadows_start..shadows_end))
            }
            PrimitiveKind::Quad => {
                let quads_start = self.quads_start;
                let mut quads_end = quads_start + 1;
                self.quads_iter.next();
                while self
                    .quads_iter
                    .next_if(|quad| (quad.order, batch_kind) < max_order_and_kind)
                    .is_some()
                {
                    quads_end += 1;
                }
                self.quads_start = quads_end;
                Some(PrimitiveBatch::Quads(quads_start..quads_end))
            }
            PrimitiveKind::Path => {
                let paths_start = self.paths_start;
                let mut paths_end = paths_start + 1;
                self.paths_iter.next();
                while self
                    .paths_iter
                    .next_if(|path| (path.order, batch_kind) < max_order_and_kind)
                    .is_some()
                {
                    paths_end += 1;
                }
                self.paths_start = paths_end;
                Some(PrimitiveBatch::Paths(paths_start..paths_end))
            }
            PrimitiveKind::Underline => {
                let underlines_start = self.underlines_start;
                let mut underlines_end = underlines_start + 1;
                self.underlines_iter.next();
                while self
                    .underlines_iter
                    .next_if(|underline| (underline.order, batch_kind) < max_order_and_kind)
                    .is_some()
                {
                    underlines_end += 1;
                }
                self.underlines_start = underlines_end;
                Some(PrimitiveBatch::Underlines(underlines_start..underlines_end))
            }
            PrimitiveKind::MonochromeSprite => {
                let texture_id = self.monochrome_sprites_iter.peek().unwrap().tile.texture_id;
                let sprites_start = self.monochrome_sprites_start;
                let mut sprites_end = sprites_start + 1;
                self.monochrome_sprites_iter.next();
                while self
                    .monochrome_sprites_iter
                    .next_if(|sprite| {
                        (sprite.order, batch_kind) < max_order_and_kind
                            && sprite.tile.texture_id == texture_id
                    })
                    .is_some()
                {
                    sprites_end += 1;
                }
                self.monochrome_sprites_start = sprites_end;
                Some(PrimitiveBatch::MonochromeSprites {
                    texture_id,
                    range: sprites_start..sprites_end,
                })
            }
            PrimitiveKind::SubpixelSprite => {
                let texture_id = self.subpixel_sprites_iter.peek().unwrap().tile.texture_id;
                let sprites_start = self.subpixel_sprites_start;
                let mut sprites_end = sprites_start + 1;
                self.subpixel_sprites_iter.next();
                while self
                    .subpixel_sprites_iter
                    .next_if(|sprite| {
                        (sprite.order, batch_kind) < max_order_and_kind
                            && sprite.tile.texture_id == texture_id
                    })
                    .is_some()
                {
                    sprites_end += 1;
                }
                self.subpixel_sprites_start = sprites_end;
                Some(PrimitiveBatch::SubpixelSprites {
                    texture_id,
                    range: sprites_start..sprites_end,
                })
            }
            PrimitiveKind::PolychromeSprite => {
                let texture_id = self.polychrome_sprites_iter.peek().unwrap().tile.texture_id;
                let sprites_start = self.polychrome_sprites_start;
                let mut sprites_end = sprites_start + 1;
                self.polychrome_sprites_iter.next();
                while self
                    .polychrome_sprites_iter
                    .next_if(|sprite| {
                        (sprite.order, batch_kind) < max_order_and_kind
                            && sprite.tile.texture_id == texture_id
                    })
                    .is_some()
                {
                    sprites_end += 1;
                }
                self.polychrome_sprites_start = sprites_end;
                Some(PrimitiveBatch::PolychromeSprites {
                    texture_id,
                    range: sprites_start..sprites_end,
                })
            }
            PrimitiveKind::Surface => {
                let surfaces_start = self.surfaces_start;
                let mut surfaces_end = surfaces_start + 1;
                self.surfaces_iter.next();
                while self
                    .surfaces_iter
                    .next_if(|surface| (surface.order, batch_kind) < max_order_and_kind)
                    .is_some()
                {
                    surfaces_end += 1;
                }
                self.surfaces_start = surfaces_end;
                Some(PrimitiveBatch::Surfaces(surfaces_start..surfaces_end))
            }
            PrimitiveKind::Layer => self.layers_iter.next().map(|&at| PrimitiveBatch::Layer(at as usize)),
        }
    }
}

#[derive(Debug)]
#[cfg_attr(
    all(
        any(target_os = "linux", target_os = "freebsd"),
        not(any(feature = "x11", feature = "wayland"))
    ),
    allow(dead_code)
)]
#[allow(missing_docs)]
pub enum PrimitiveBatch {
    Shadows(Range<usize>),
    Quads(Range<usize>),
    Paths(Range<usize>),
    Underlines(Range<usize>),
    MonochromeSprites {
        texture_id: AtlasTextureId,
        range: Range<usize>,
    },
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    SubpixelSprites {
        texture_id: AtlasTextureId,
        range: Range<usize>,
    },
    PolychromeSprites {
        texture_id: AtlasTextureId,
        range: Range<usize>,
    },
    Surfaces(Range<usize>),
    /// KaminIDE patch: retained layer `index` (`Scene::layer`), drawn from its own batches.
    Layer(usize),
}

impl PrimitiveBatch {
    #[expect(missing_docs)]
    pub fn label(&self) -> String {
        match self {
            Self::Shadows(range) => format!("shadows ({})", range.len()),
            Self::Quads(range) => format!("quads ({})", range.len()),
            Self::Paths(range) => format!("paths ({})", range.len()),
            Self::Underlines(range) => format!("underlines ({})", range.len()),
            Self::MonochromeSprites { texture_id, range } => {
                format!(
                    "monochrome sprites ({}) on atlas {}",
                    range.len(),
                    texture_id.index
                )
            }
            Self::SubpixelSprites { texture_id, range } => {
                format!(
                    "subpixel sprites ({}) on atlas {}",
                    range.len(),
                    texture_id.index
                )
            }
            Self::PolychromeSprites { texture_id, range } => {
                format!(
                    "polychrome sprites ({}) on atlas {}",
                    range.len(),
                    texture_id.index
                )
            }
            Self::Surfaces(range) => format!("surfaces ({})", range.len()),
            Self::Layer(index) => format!("layer {index}"),
        }
    }
}

#[derive(Default, Debug, Copy, Clone, PartialEq)]
#[repr(C)]
#[expect(missing_docs)]
pub struct Quad {
    pub order: DrawOrder,
    pub border_style: BorderStyle,
    pub bounds: Bounds<ScaledPixels>,
    pub content_mask: ContentMask<ScaledPixels>,
    pub background: Background,
    pub border_color: Hsla,
    pub corner_radii: Corners<ScaledPixels>,
    pub border_widths: Edges<ScaledPixels>,
    /// KaminIDE patch: elliptical corners (`CornerEllipse`); off: circular.
    pub ellipse: CornerEllipse,
    /// KaminIDE patch: the rounded overflow clip it is drawn through (`CurveId`).
    pub corner_clip: CurveId,
    /// KaminIDE patch: преобразование квада (`transform` в CSS).
    ///
    /// У спрайтов оно было с самого начала, у квадов — нет, поэтому повернуть
    /// или отмасштабировать можно было только текст, но не его подложку.
    /// Раскладка матрицу не знает: элемент занимает своё место, а рисуется
    /// преобразованным — ровно как в CSS.
    ///
    /// Поле идёт ПОСЛЕДНИМ и обязано совпадать с концом `struct Quad` в
    /// `shaders.hlsl`: раскладка структуры уезжает молча, без ошибки сборки.
    pub transformation: TransformationMatrix,
}

/// KaminIDE patch: the vertical radii of a quad's corners, its
/// `corner_radii` holding the horizontal ones (css-backgrounds-3 §5.1:
/// `border-radius: H / V` gives each corner a quarter ellipse; a percentage
/// on a box that is not square does too). Radii come already reduced by the
/// one factor of §5.5, so the quad does not clamp them. The shader draws the
/// border's inner edge as the outer ellipse shrunk by the border widths of
/// its two sides (§5.4). Without it (`on == 0`) a corner is the circle of
/// its `corner_radii`. Blink draws such a box as one `SkRRect` (elliptical
/// radii per corner) rather than through a mask.
#[derive(Default, Debug, Copy, Clone, PartialEq)]
#[repr(C)]
pub struct CornerEllipse {
    /// Vertical radius per corner: top left, top right, bottom right, bottom left.
    pub radii_y: [f32; 4],
    /// Nonzero: the corners are the ellipses `corner_radii` by `radii_y`.
    pub on: u32,
    /// The border's style: 0 solid, 1 double (two lines of a third of the
    /// width each, css-backgrounds-3 §4.2).
    pub style: u32,
    /// Nonzero: the sides take `side_colors` instead of the quad's border
    /// colour, meeting on each corner's diagonal from the outer to the inner
    /// corner (css-backgrounds-3 §4.4).
    pub sides: u32,
    /// Layout padding to 16 bytes (`shaders.hlsl`).
    pub pad: u32,
    /// Top, right, bottom and left side colours (`sides`).
    pub side_colors: [Hsla; 4],
}

impl From<Quad> for Primitive {
    fn from(quad: Quad) -> Self {
        Primitive::Quad(quad)
    }
}

#[derive(Debug, Copy, Clone, PartialEq)]
#[repr(C)]
#[expect(missing_docs)]
pub struct Underline {
    pub order: DrawOrder,
    pub pad: u32, // align to 8 bytes
    pub bounds: Bounds<ScaledPixels>,
    pub content_mask: ContentMask<ScaledPixels>,
    pub color: Hsla,
    pub thickness: ScaledPixels,
    pub wavy: PaddedBool32,
    /// KaminIDE patch: the rounded overflow clip it is drawn through (`CurveId`).
    pub corner_clip: CurveId,
}

impl From<Underline> for Primitive {
    fn from(underline: Underline) -> Self {
        Primitive::Underline(underline)
    }
}

#[derive(Debug, Copy, Clone, PartialEq)]
#[repr(C)]
#[expect(missing_docs)]
pub struct Shadow {
    pub order: DrawOrder,
    pub blur_radius: ScaledPixels,
    pub bounds: Bounds<ScaledPixels>,
    pub corner_radii: Corners<ScaledPixels>,
    pub content_mask: ContentMask<ScaledPixels>,
    pub color: Hsla,
    /// KaminIDE patch (теперь и upstream): коробка самого элемента. Кроме
    /// внутренней тени upstream, ею же вырезается наружная тень — она не
    /// рисуется ПОД коробкой (css-backgrounds-3 §box-shadow: «the shadow is
    /// not painted inside the border box»; Blink `ClipToBorderEdge`). Наш
    /// прежний `box_bounds` слит в это поле.
    pub element_bounds: Bounds<ScaledPixels>,
    pub element_corner_radii: Corners<ScaledPixels>,
    /// 0 = drop shadow (rendered outside the element), 1 = inset shadow (rendered inside).
    pub inset: u32,
    pub pad: u32, // align to 8 bytes
    /// KaminIDE patch: the rounded overflow clip it is drawn through (`CurveId`).
    pub corner_clip: CurveId,
}

impl From<Shadow> for Primitive {
    fn from(shadow: Shadow) -> Self {
        Primitive::Shadow(shadow)
    }
}

/// The style of a border.
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[repr(C)]
pub enum BorderStyle {
    /// A solid border.
    #[default]
    Solid = 0,
    /// A dashed border.
    Dashed = 1,
    /// KaminIDE patch: точечная рамка (`border-style: dotted`).
    ///
    /// Тот же штриховой узор, но с квадратной ячейкой: штрих равен зазору,
    /// а не вдвое длиннее. Номер обязан совпадать с веткой шейдера.
    Dotted = 2,
}

/// A data type representing a 2 dimensional transformation that can be applied to an element.
#[derive(Debug, Clone, Copy, PartialEq)]
#[repr(C)]
pub struct TransformationMatrix {
    /// 2x2 matrix containing rotation and scale,
    /// stored row-major
    pub rotation_scale: [[f32; 2]; 2],
    /// translation vector
    pub translation: [f32; 2],
}

impl Eq for TransformationMatrix {}

impl TransformationMatrix {
    /// The unit matrix, has no effect.
    pub fn unit() -> Self {
        Self {
            rotation_scale: [[1.0, 0.0], [0.0, 1.0]],
            translation: [0.0, 0.0],
        }
    }

    /// Move the origin by a given point
    pub fn translate(mut self, point: Point<ScaledPixels>) -> Self {
        self.compose(Self {
            rotation_scale: [[1.0, 0.0], [0.0, 1.0]],
            translation: [point.x.0, point.y.0],
        })
    }

    /// Clockwise rotation in radians around the origin
    pub fn rotate(self, angle: Radians) -> Self {
        self.compose(Self {
            rotation_scale: [
                [angle.0.cos(), -angle.0.sin()],
                [angle.0.sin(), angle.0.cos()],
            ],
            translation: [0.0, 0.0],
        })
    }

    /// Scale around the origin
    pub fn scale(self, size: Size<f32>) -> Self {
        self.compose(Self {
            rotation_scale: [[size.width, 0.0], [0.0, size.height]],
            translation: [0.0, 0.0],
        })
    }

    /// KaminIDE patch: скос (`transform: skew`).
    ///
    /// Матрица общая, поэтому скос выражается ею напрямую — отдельного
    /// примитива не нужно. Углы в радианах: `x` наклоняет по горизонтали,
    /// `y` по вертикали.
    pub fn skew(self, x: Radians, y: Radians) -> Self {
        self.compose(Self {
            rotation_scale: [[1.0, x.0.tan()], [y.0.tan(), 1.0]],
            translation: [0.0, 0.0],
        })
    }

    /// Perform matrix multiplication with another transformation
    /// to produce a new transformation that is the result of
    /// applying both transformations: first, `other`, then `self`.
    #[inline]
    pub fn compose(self, other: TransformationMatrix) -> TransformationMatrix {
        if other == Self::unit() {
            return self;
        }
        // Perform matrix multiplication
        TransformationMatrix {
            rotation_scale: [
                [
                    self.rotation_scale[0][0] * other.rotation_scale[0][0]
                        + self.rotation_scale[0][1] * other.rotation_scale[1][0],
                    self.rotation_scale[0][0] * other.rotation_scale[0][1]
                        + self.rotation_scale[0][1] * other.rotation_scale[1][1],
                ],
                [
                    self.rotation_scale[1][0] * other.rotation_scale[0][0]
                        + self.rotation_scale[1][1] * other.rotation_scale[1][0],
                    self.rotation_scale[1][0] * other.rotation_scale[0][1]
                        + self.rotation_scale[1][1] * other.rotation_scale[1][1],
                ],
            ],
            translation: [
                self.translation[0]
                    + self.rotation_scale[0][0] * other.translation[0]
                    + self.rotation_scale[0][1] * other.translation[1],
                self.translation[1]
                    + self.rotation_scale[1][0] * other.translation[0]
                    + self.rotation_scale[1][1] * other.translation[1],
            ],
        }
    }

    /// Apply transformation to a point, mainly useful for debugging
    pub fn apply(&self, point: Point<Pixels>) -> Point<Pixels> {
        let input = [point.x.0, point.y.0];
        let mut output = self.translation;
        for (i, output_cell) in output.iter_mut().enumerate() {
            for (k, input_cell) in input.iter().enumerate() {
                *output_cell += self.rotation_scale[i][k] * *input_cell;
            }
        }
        Point::new(output[0].into(), output[1].into())
    }
}

impl Default for TransformationMatrix {
    fn default() -> Self {
        Self::unit()
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
#[repr(C)]
#[expect(missing_docs)]
pub struct MonochromeSprite {
    pub order: DrawOrder,
    pub pad: u32,
    pub bounds: Bounds<ScaledPixels>,
    pub content_mask: ContentMask<ScaledPixels>,
    pub color: Hsla,
    pub tile: AtlasTile,
    /// KaminIDE patch: the rounded overflow clip it is drawn through (`CurveId`).
    pub corner_clip: CurveId,
    pub transformation: TransformationMatrix,
}

impl From<MonochromeSprite> for Primitive {
    fn from(sprite: MonochromeSprite) -> Self {
        Primitive::MonochromeSprite(sprite)
    }
}

#[derive(Copy, Clone, Debug, PartialEq)]
#[repr(C)]
#[expect(missing_docs)]
pub struct SubpixelSprite {
    pub order: DrawOrder,
    pub pad: u32, // align to 8 bytes
    pub bounds: Bounds<ScaledPixels>,
    pub content_mask: ContentMask<ScaledPixels>,
    pub color: Hsla,
    pub tile: AtlasTile,
    /// KaminIDE patch: the rounded overflow clip it is drawn through (`CurveId`).
    pub corner_clip: CurveId,
    pub transformation: TransformationMatrix,
}

impl From<SubpixelSprite> for Primitive {
    fn from(sprite: SubpixelSprite) -> Self {
        Primitive::SubpixelSprite(sprite)
    }
}

/// KaminIDE patch: `PolychromeSprite::pad`: the nearest texel, no interpolation.
pub const SPRITE_NEAREST: u32 = 1;
/// KaminIDE patch: a small image enlarged many times: a cubic B-spline between
/// its texels, and noise below one level of colour on every device pixel. A
/// bilinear enlargement shows the texels as squares, and eight bits show steps
/// on a slow slope.
pub const SPRITE_SMOOTH: u32 = 2;
/// KaminIDE patch: the colours of the texture are multiplied by its alpha.
pub const SPRITE_PREMULTIPLIED: u32 = 4;
/// KaminIDE patch: an opaque page on one flat colour, `PolychromeSprite::wash`,
/// that gives way to what is painted under the sprite, channel by channel: text
/// smoothed in colour keeps its edges over a ground its painter never saw.
pub const SPRITE_KEYED: u32 = 8;

#[derive(Copy, Clone, Debug, PartialEq)]
#[repr(C)]
#[expect(missing_docs)]
pub struct PolychromeSprite {
    pub order: DrawOrder,
    pub pad: u32, // KaminIDE patch: ABI-aligned sampling flags, `SPRITE_*`
    pub grayscale: PaddedBool32,
    pub opacity: f32,
    pub bounds: Bounds<ScaledPixels>,
    pub content_mask: ContentMask<ScaledPixels>,
    pub corner_radii: Corners<ScaledPixels>,
    pub tile: AtlasTile,
    /// KaminIDE patch: a repeated image (`Window::with_sprite_pattern`): the
    /// image fills cells of this size laid from `bounds.origin` over all of
    /// `bounds`, each cell exactly as a sprite of that cell would draw it.
    /// Zero: one image stretched over `bounds`.
    pub pattern: Size<ScaledPixels>,
    /// KaminIDE patch: the colour the image is mixed with, by its alpha
    /// (`Window::paint_backdrop_image`). Transparent: the image alone. The
    /// ground of a keyed page (`SPRITE_KEYED`), from `page_ground`.
    pub wash: crate::Rgba,
    /// KaminIDE patch: the rounded overflow clip it is drawn through (`CurveId`).
    pub corner_clip: CurveId,
    /// KaminIDE patch: преобразование картинки — см. `Quad::transformation`.
    /// Поле последнее и обязано совпадать с концом структуры в шейдере.
    pub transformation: TransformationMatrix,
}

/// KaminIDE patch: описатель ЧУЖОЙ текстуры (кадр браузера), лежащей в
/// атласе. Наружу отдаётся как непрозрачный тип: приложение не должно знать
/// про внутренности атласа.
#[derive(Clone, Debug)]
pub struct ExternalTexture(pub(crate) AtlasTile, pub(crate) Option<crate::Rgba>, pub(crate) bool);

/// KaminIDE patch: the ground a page is painted on. After a change of theme the
/// page shows its last frame until its producer has painted the next one, so
/// the ground it had `before` goes along, packed into the alpha: the renderer
/// takes the one it finds along the edges of the frame.
pub fn page_ground(now: [u8; 3], before: [u8; 3]) -> crate::Rgba {
    let [r, g, b] = now.map(|v| f32::from(v) / 255.0);
    crate::Rgba { r, g, b, a: u32::from_be_bytes([0, before[0], before[1], before[2]]) as f32 }
}

/// KaminIDE patch: the flags and the wash of a sprite that shows a page: on a
/// flat `ground` that gives way to the frame, or as it is.
pub(crate) fn page_sprite(ground: Option<crate::Rgba>) -> (u32, crate::Rgba) {
    match ground {
        Some(ground) => (SPRITE_PREMULTIPLIED | SPRITE_KEYED, ground),
        None => (SPRITE_PREMULTIPLIED, crate::Rgba::default()),
    }
}

impl ExternalTexture {
    /// Only the keyed chat producer reserves pixels in the left margin.
    pub fn with_feed_margin(mut self) -> Self {
        self.2 = true;
        self
    }

    pub(crate) fn pattern(&self) -> crate::Size<crate::ScaledPixels> {
        if self.2 && self.1.is_some() {
            crate::size(crate::ScaledPixels(-1.0), crate::ScaledPixels(0.0))
        } else {
            Default::default()
        }
    }

    /// KaminIDE patch: the same frame, painted by its producer on the flat
    /// colour `ground` (`page_ground`); that colour gives way to what lies
    /// under the sprite.
    pub fn on_ground(&self, ground: crate::Rgba) -> Self {
        Self(self.0.clone(), Some(ground), self.2)
    }

    /// KaminIDE patch: тот же кадр, но с обрезкой до `width`×`height`
    /// (в физических px, от левого верхнего угла).
    ///
    /// Нужно при ресайзе: пока браузер не перевёрстывал, лучше показать ЧАСТЬ
    /// старого кадра пиксель в пиксель, чем сжать его целиком — сжатие глаз
    /// ловит сразу.
    pub fn cropped(&self, width: i32, height: i32) -> Self {
        let mut tile = self.0.clone();
        tile.bounds.size.width = crate::DevicePixels(width.max(1)).min(tile.bounds.size.width);
        tile.bounds.size.height = crate::DevicePixels(height.max(1)).min(tile.bounds.size.height);
        Self(tile, self.1, self.2)
    }

    /// KaminIDE patch: вырезка региона кадра СО СМЕЩЕНИЕМ (физические px).
    ///
    /// Chromium кладёт страницу внутри буфера не с угла: при ресайзе
    /// `content_rect` бывает `482×369 @0,64`, а края буфера прозрачны и
    /// рисуются чёрным. Обрезка только по размеру (`cropped`) оставляла
    /// чёрную полосу СВЕРХУ — нужно и смещение начала.
    pub fn region(&self, x: i32, y: i32, width: i32, height: i32) -> Self {
        let mut tile = self.0.clone();
        let max_w = (tile.bounds.size.width.0 - x).max(1);
        let max_h = (tile.bounds.size.height.0 - y).max(1);
        tile.bounds.origin.x = tile.bounds.origin.x + crate::DevicePixels(x.max(0));
        tile.bounds.origin.y = tile.bounds.origin.y + crate::DevicePixels(y.max(0));
        tile.bounds.size.width = crate::DevicePixels(width.clamp(1, max_w));
        tile.bounds.size.height = crate::DevicePixels(height.clamp(1, max_h));
        Self(tile, self.1, self.2)
    }

    /// KaminIDE patch: тот же слот атласа, но кадр другого размера.
    pub fn with_size(&self, width: i32, height: i32) -> Self {
        let mut tile = self.0.clone();
        tile.bounds.size.width = crate::DevicePixels(width.max(1));
        tile.bounds.size.height = crate::DevicePixels(height.max(1));
        Self(tile, self.1, self.2)
    }

    /// KaminIDE patch: размер кадра в физических px.
    pub fn size(&self) -> (i32, i32) {
        (self.0.bounds.size.width.0, self.0.bounds.size.height.0)
    }
}

impl From<PolychromeSprite> for Primitive {
    fn from(sprite: PolychromeSprite) -> Self {
        Primitive::PolychromeSprite(sprite)
    }
}

#[derive(Clone, Debug)]
#[allow(missing_docs)]
pub struct PaintSurface {
    pub order: DrawOrder,
    pub bounds: Bounds<ScaledPixels>,
    pub content_mask: ContentMask<ScaledPixels>,
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    pub image_buffer: core_video::pixel_buffer::CVPixelBuffer,
    /// KaminIDE patch: на Windows Surface-примитив переиспользован под
    /// backdrop blur — скругление маски композита.
    #[cfg(not(target_os = "macos"))]
    pub corner_radii: Corners<ScaledPixels>,
    /// KaminIDE patch: радиус размытия из `backdrop-filter: blur(N)`.
    /// Без него `blur(2px)` и `blur(40px)` рисовались одинаково.
    #[cfg(not(target_os = "macos"))]
    pub blur_radius: f32,
    /// KaminIDE patch: номер группы плюс единица, если примитив — не размытие
    /// фона, а метка «здесь положить готовый буфер группы N».
    #[cfg(not(target_os = "macos"))]
    pub group: u32,
    /// KaminIDE patch: прозрачность группы целиком.
    #[cfg(not(target_os = "macos"))]
    pub opacity: f32,
    /// KaminIDE patch: цветовые функции `backdrop-filter` матрицей 4×5 над
    /// НЕумноженным RGBA (строки R, G, B, A: четыре множителя и сдвиг).
    #[cfg(not(target_os = "macos"))]
    pub color_matrix: Option<[f32; 20]>,
    /// KaminIDE patch: кусок плоскости (`PaintGroup::fragments`) плюс
    /// единица; 0 — обрезка многоугольником самой группы.
    #[cfg(not(target_os = "macos"))]
    pub fragment: u32,
}

impl From<PaintSurface> for Primitive {
    fn from(surface: PaintSurface) -> Self {
        Primitive::Surface(surface)
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash)]
#[expect(missing_docs)]
pub struct PathId(pub usize);

/// A line made up of a series of vertices and control points.
#[derive(Clone, Debug)]
#[expect(missing_docs)]
pub struct Path<P: Clone + Debug + Default + PartialEq> {
    pub id: PathId,
    pub order: DrawOrder,
    pub bounds: Bounds<P>,
    pub content_mask: ContentMask<P>,
    /// KaminIDE patch: the rounded overflow clip it is drawn through, in
    /// device pixels (`CurveId`; set when the scaled path is painted).
    pub corner_clip: CurveId,
    pub vertices: Vec<PathVertex<P>>,
    pub color: Background,
    /// Original color coordinates and destination-to-source matrix for vector presentation.
    pub color_mapping: Option<(Bounds<P>, TransformationMatrix)>,
    start: Point<P>,
    current: Point<P>,
    contour_count: usize,
}

impl Path<Pixels> {
    /// Create a new path with the given starting point.
    pub fn new(start: Point<Pixels>) -> Self {
        Self {
            id: PathId(0),
            order: DrawOrder::default(),
            vertices: Vec::new(),
            start,
            current: start,
            bounds: Bounds {
                origin: start,
                size: Default::default(),
            },
            content_mask: Default::default(),
            corner_clip: CurveId::NONE,
            color: Default::default(),
            color_mapping: None,
            contour_count: 0,
        }
    }

    /// Scale this path by the given factor.
    pub fn scale(&self, factor: f32) -> Path<ScaledPixels> {
        Path {
            id: self.id,
            order: self.order,
            bounds: self.bounds.scale(factor),
            content_mask: self.content_mask.scale(factor),
            corner_clip: self.corner_clip,
            vertices: self
                .vertices
                .iter()
                .map(|vertex| vertex.scale(factor))
                .collect(),
            start: self.start.map(|start| start.scale(factor)),
            current: self.current.scale(factor),
            contour_count: self.contour_count,
            color: self.color,
            color_mapping: self.color_mapping.as_ref().map(|(bounds, matrix)| {
                let mut matrix = *matrix;
                matrix.translation[0] *= factor;
                matrix.translation[1] *= factor;
                (bounds.scale(factor), matrix)
            }),
        }
    }

    /// Move the start, current point to the given point.
    pub fn move_to(&mut self, to: Point<Pixels>) {
        self.contour_count += 1;
        self.start = to;
        self.current = to;
    }

    /// Draw a straight line from the current point to the given point.
    pub fn line_to(&mut self, to: Point<Pixels>) {
        self.contour_count += 1;
        if self.contour_count > 1 {
            self.push_triangle(
                (self.start, self.current, to),
                (point(0., 1.), point(0., 1.), point(0., 1.)),
            );
        }
        self.current = to;
    }

    /// Draw a curve from the current point to the given point, using the given control point.
    pub fn curve_to(&mut self, to: Point<Pixels>, ctrl: Point<Pixels>) {
        self.contour_count += 1;
        if self.contour_count > 1 {
            self.push_triangle(
                (self.start, self.current, to),
                (point(0., 1.), point(0., 1.), point(0., 1.)),
            );
        }

        self.push_triangle(
            (self.current, ctrl, to),
            (point(0., 0.), point(0.5, 0.), point(1., 1.)),
        );
        self.current = to;
    }

    /// Push a triangle to the Path.
    pub fn push_triangle(
        &mut self,
        xy: (Point<Pixels>, Point<Pixels>, Point<Pixels>),
        st: (Point<f32>, Point<f32>, Point<f32>),
    ) {
        self.bounds = self
            .bounds
            .union(&Bounds {
                origin: xy.0,
                size: Default::default(),
            })
            .union(&Bounds {
                origin: xy.1,
                size: Default::default(),
            })
            .union(&Bounds {
                origin: xy.2,
                size: Default::default(),
            });

        self.vertices.push(PathVertex {
            xy_position: xy.0,
            st_position: st.0,
            content_mask: Default::default(),
        });
        self.vertices.push(PathVertex {
            xy_position: xy.1,
            st_position: st.1,
            content_mask: Default::default(),
        });
        self.vertices.push(PathVertex {
            xy_position: xy.2,
            st_position: st.2,
            content_mask: Default::default(),
        });
    }
}

impl<T> Path<T>
where
    T: Clone + Debug + Default + PartialEq + PartialOrd + Add<T, Output = T> + Sub<Output = T>,
{
    #[allow(unused)]
    #[expect(missing_docs)]
    pub fn clipped_bounds(&self) -> Bounds<T> {
        self.bounds.intersect(&self.content_mask.bounds)
    }
}

impl From<Path<ScaledPixels>> for Primitive {
    fn from(path: Path<ScaledPixels>) -> Self {
        Primitive::Path(path)
    }
}

#[derive(Clone, Debug)]
#[repr(C)]
#[expect(missing_docs)]
pub struct PathVertex<P: Clone + Debug + Default + PartialEq> {
    pub xy_position: Point<P>,
    pub st_position: Point<f32>,
    pub content_mask: ContentMask<P>,
}

#[expect(missing_docs)]
impl PathVertex<Pixels> {
    pub fn scale(&self, factor: f32) -> PathVertex<ScaledPixels> {
        PathVertex {
            xy_position: self.xy_position.scale(factor),
            st_position: self.st_position,
            content_mask: self.content_mask.scale(factor),
        }
    }
}

/// KaminIDE patch: the primitives of `scene` in the order its batches draw
/// them, a retained layer's in its place (`Window::painted_sequence`): each
/// as its debug form without its draw order, with its bounds within its
/// content mask.
#[cfg(any(test, feature = "test-support"))]
pub(crate) fn draw_sequence(scene: &Scene, out: &mut Vec<(String, Bounds<ScaledPixels>)>) {
    fn push(out: &mut Vec<(String, Bounds<ScaledPixels>)>, kind: &str, p: Primitive) {
        let text = match &p {
            Primitive::Shadow(x) => format!("{x:?}"),
            Primitive::Quad(x) => format!("{x:?}"),
            Primitive::Gradient(x) => format!("{x:?}"),
            Primitive::Path(x) => format!("{x:?}"),
            Primitive::Underline(x) => format!("{x:?}"),
            Primitive::MonochromeSprite(x) => format!("{x:?}"),
            Primitive::SubpixelSprite(x) => format!("{x:?}"),
            Primitive::PolychromeSprite(x) => format!("{x:?}"),
            Primitive::Surface(x) => format!("{x:?}"),
        };
        let text = match text.find("order: ") {
            Some(at) => {
                let rest = &text[at..];
                let end = rest.find(", ").map_or(rest.len(), |e| e + 2);
                format!("{}{}", &text[..at], &rest[end..])
            }
            None => text,
        };
        let ink = placed_bounds(&p).intersect(&p.content_mask().bounds);
        out.push((format!("{kind} {text}"), ink));
    }
    for batch in scene.batches() {
        match batch {
            PrimitiveBatch::Shadows(r) => scene.shadows[r].iter().for_each(|p| push(out, "shadow", (*p).into())),
            PrimitiveBatch::Quads(r) => scene.quads[r].iter().for_each(|p| {
                if p.is_analytic_gradient() {
                    let mut quad = *p;
                    let gradient = scene.gradient(quad.background.stop_count).unwrap().clone();
                    quad.background.stop_count = 0;
                    push(out, "gradient", Primitive::Gradient(GradientQuad { quad, gradient }));
                } else { push(out, "quad", (*p).into()); }
            }),
            PrimitiveBatch::Paths(r) => scene.paths[r].iter().for_each(|p| push(out, "path", p.clone().into())),
            PrimitiveBatch::Underlines(r) => scene.underlines[r].iter().for_each(|p| push(out, "underline", p.clone().into())),
            PrimitiveBatch::MonochromeSprites { range, .. } => {
                scene.monochrome_sprites[range].iter().for_each(|p| push(out, "glyph", p.clone().into()))
            }
            PrimitiveBatch::SubpixelSprites { range, .. } => {
                scene.subpixel_sprites[range].iter().for_each(|p| push(out, "subpixel", p.clone().into()))
            }
            PrimitiveBatch::PolychromeSprites { range, .. } => {
                scene.polychrome_sprites[range].iter().for_each(|p| push(out, "image", p.clone().into()))
            }
            PrimitiveBatch::Surfaces(r) => scene.surfaces[r].iter().for_each(|p| push(out, "surface", p.clone().into())),
            PrimitiveBatch::Layer(at) => {
                if let Some(layer) = scene.layer_content(at) {
                    out.push(("layer".into(), Bounds::default()));
                    draw_sequence(layer.scene(), out);
                    out.push(("end layer".into(), Bounds::default()));
                }
            }
        }
    }
}
