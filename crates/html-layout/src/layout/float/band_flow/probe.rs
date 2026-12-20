//! Пробы размеров детей полос: высота при ширине, внутренние ширины (min/max-content).

use super::kid::{Kid, Kind};
use super::tap::Tap;
use super::{Build, Probe, Shapes, frame};
use crate::hooks::IntoHooked;
use gpui::{AvailableSpace, LayoutId, Window, px, size};
use std::cell::Cell;
use std::rc::Rc;

/// Пробная раскладка ребёнка при доступной ширине `avail`: размер border-box.
pub fn probe(kid: &Kid, cb: f32, avail: f32, shapes: Option<Shapes>, p: &mut Probe) -> (f32, f32) {
    crate::work::inputs!(_unit, unit_key(kid, (cb, avail), shapes.as_ref(), p.vert));
    let old = p.fragment.as_ref().map(|f| f.probes.clone());
    if let Some(watched) = &kid.watched {
        watched.reset();
    }
    if let (Some(fragment), Some(flow)) = (&mut p.fragment, &kid.flow) {
        flow.rewind();
        fragment.probes = flow.clone();
    }
    let size = probe_of(
        kid.kind,
        &kid.build,
        cb,
        avail,
        shapes,
        kid.watched.as_deref(),
        p,
    );
    if let (Some(fragment), Some(old)) = (&mut p.fragment, old) {
        fragment.probes = old;
    }
    size
}

impl Probe<'_> {
    /// Keep the probes' elements in `engine` for the host's prepaint
    /// (`Prepared`). A frame recording solved layouts keeps none: a served
    /// frame runs no measure, so the recording's prepaint must build and name
    /// the kids as the served frame's does.
    pub(super) fn keep_prepared(&mut self, engine: super::prepared::Engine) {
        if !self.window.solved_layout_recording() {
            self.engine = Some(engine);
        }
    }
}

/// `probe` для любого построителя: каркас по виду `kind`.
#[test_pub]
pub(super) fn probe_of(
    kind: Kind,
    build: &Build,
    cb: f32,
    avail: f32,
    shapes: Option<Shapes>,
    watched: Option<&crate::layout::fragment::paginate::watch::Watched>,
    p: &mut Probe,
) -> (f32, f32) {
    // Готовое дерево плана живёт до paint; только числовая проба может
    // освобождать свои элементы сразу после измерения.
    if p.engine.is_some() {
        probe_layout(kind, build, cb, avail, shapes, watched, p)
    } else {
        p.temporary_layout(|p| probe_layout(kind, build, cb, avail, shapes, watched, p))
    }
}

fn probe_layout(
    kind: Kind,
    build: &Build,
    cb: f32,
    avail: f32,
    shapes: Option<Shapes>,
    watched: Option<&crate::layout::fragment::paginate::watch::Watched>,
    p: &mut Probe,
) -> (f32, f32) {
    crate::work::add!(BandProbeCalls, 1);
    let positioning = p.positioning.clone();
    let _positioning = positioning.as_ref().map(|p| p.isolate());
    let clamp_scope = p.clamp.as_ref().map(|(key, m)| m.enter(*key));
    let _flow_scope = p.fragment.as_ref().map(|f| f.probes.enter());
    let tap = Rc::new(Cell::new(None));
    let vert = p.vert;
    crate::work::add!(FloatChildBuilds, 1);
    let child = {
        crate::work::time!(_build, BandProbeBuildNs);
        build(cb, avail, shapes, None, None)
    };
    let mut el = frame(kind, avail, child, tap.clone(), vert, &p.paint, &p.build);
    let room = AvailableSpace::Definite(px(avail.max(0.0)));
    let space = if vert {
        size(AvailableSpace::MaxContent, room)
    } else {
        size(room, AvailableSpace::MaxContent)
    };
    crate::work::add!(FloatChildLayouts, 1);
    let root_size = {
        crate::work::time!(_layout, BandProbeLayoutNs);
        el.layout_as_root_unrounded(space, p.window, p.cx)
    };
    // (строчный, блочный) размер: в вертикальном письме — (высота, ширина).
    let (w, h) = unrounded(&tap, p.window);
    p.last_overflow = tap.get().map_or_else(Default::default, |id| {
        p.window.layout_overflow_contribution(id)
    });
    p.last_geometry = match (&p.fragment, tap.get()) {
        (Some(f), Some(id)) => f.probes.relative(id, f.node.axis, p.window),
        _ => Default::default(),
    };
    // LayoutId временной пробы нельзя читать после освобождения `el`.
    // Сохраняем числа и для обычных блочных потомков без собственных строк.
    if let (Some(watched), Some(f), Some(id)) = (watched, &p.fragment, tap.get())
        && let Some(bounds) =
            crate::layout::fragment::geometry::Node::capture(id, p.window).bounds(p.window)
    {
        p.last_geometry.boxes.extend(
            watched
                .laid_axis(bounds.origin, bounds.size, f.node.axis, p.window)
                .boxes,
        );
    }
    p.last_clamp = match (clamp_scope, tap.get()) {
        (Some(scope), Some(id)) => scope.finish(id, p.window),
        _ => Default::default(),
    };
    p.last_prepared = p.engine.as_ref().map_or_else(Default::default, |engine| {
        super::prepared::Prepared::new(
            el,
            engine.clone(),
            p.window.element_id_context(),
            space,
            root_size,
        )
    });
    if vert { (h, w) } else { (w, h) }
}

/// Размер ребёнка по его `LayoutId` — БЕЗ округления к физической точке:
/// полосы складывают ширины, и округление каждой копится (`units-005`:
/// десять флоатов по `0.87em` в `8.7em`).
pub(super) fn unrounded(tap: &Rc<Cell<Option<LayoutId>>>, window: &mut Window) -> (f32, f32) {
    match tap.get() {
        Some(id) => {
            let s = window.layout_size_unrounded(id);
            (f32::from(s.width), f32::from(s.height))
        }
        None => (0.0, 0.0),
    }
}

/// Внутренние ширины ребёнка (min-content, max-content) border-box.
pub(super) fn intrinsic(kid: &Kid, p: &mut Probe) -> (f32, f32) {
    if let Some(size) = kid.intrinsic.get() {
        return size;
    }
    crate::work::inputs!(_unit, unit_key(kid, (-1.0, -1.0), None, p.vert));
    let old = p.fragment.as_ref().map(|f| f.probes.clone());
    if let (Some(fragment), Some(flow)) = (&mut p.fragment, &kid.flow) {
        flow.rewind();
        fragment.probes = flow.clone();
    }
    let size = intrinsic_of(&kid.build, p);
    kid.intrinsic.set(Some(size));
    if let (Some(fragment), Some(old)) = (&mut p.fragment, old) {
        fragment.probes = old;
    }
    size
}

/// Внутренние ширины того, что строит `build` (ребёнок или голова прогона).
#[test_pub]
pub(super) fn intrinsic_of(build: &Build, p: &mut Probe) -> (f32, f32) {
    p.temporary_layout(|p| intrinsic_layout(build, p))
}

fn intrinsic_layout(build: &Build, p: &mut Probe) -> (f32, f32) {
    crate::work::add!(BandIntrinsicCalls, 1);
    let positioning = p.positioning.clone();
    let _positioning = positioning.as_ref().map(|p| p.isolate());
    let _clamp_scope = p.clamp.as_ref().map(|(key, m)| m.enter(*key));
    let _flow_scope = p.fragment.as_ref().map(|f| f.probes.enter());
    let tap = Rc::new(Cell::new(None));
    let measure = p.vert.then(crate::text::vertical::InlineMeasure::default);
    crate::work::add!(FloatChildBuilds, 1);
    let inner = {
        crate::work::time!(_build, BandIntrinsicBuildNs);
        build(0.0, 0.0, None, None, measure.clone())
    };
    let mut el = Tap { inner, id: tap }.hooked();
    let root = el.request_layout(p.window, p.cx);
    let vert = p.vert;
    let w = |a: AvailableSpace, p: &mut Probe| {
        crate::work::add!(FloatIntrinsicQueries, 1);
        crate::work::time!(_layout, BandIntrinsicLayoutNs);
        if vert {
            // Повёрнутый текст свою длину высотой не заявляет (растягивается
            // окном) — берём её у самого текста через сборщик
            // intrinsic measurement; коробка без текста отвечает раскладкой.
            if let Some(measure) = &measure {
                measure.reset();
            }
            let size = p.window.measure_layout_size(
                root,
                size(AvailableSpace::MaxContent, a),
                gpui::Axis::Vertical,
                p.cx,
            );
            let text = measure.as_ref().map_or(0.0, |measure| measure.extent());
            let laid = f32::from(size.height);
            if text > 0.0 { text.min(laid) } else { laid }
        } else {
            f32::from(
                p.window
                    .measure_layout_size(
                        root,
                        size(a, AvailableSpace::MaxContent),
                        gpui::Axis::Horizontal,
                        p.cx,
                    )
                    .width,
            )
        }
    };
    let mn = w(AvailableSpace::MinContent, p);
    let mx = w(AvailableSpace::MaxContent, p);
    (mn, mx.max(mn))
}

/// The layout unit of a probe for `work::inputs`: the node with every input
/// of its probe (context and available widths, the float exclusions from its
/// top, the writing direction). A box without a node of its own is keyed by
/// its builder, which is new every frame, so it never counts as repeated.
#[cfg(feature = "work-counters")]
fn unit_key(kid: &Kid, (cb, avail): (f32, f32), shapes: Option<&Shapes>, vert: bool) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (kid.node_id, kid.flow_key, kid.anon, vert).hash(&mut h);
    std::mem::discriminant(&kid.kind).hash(&mut h);
    (cb.to_bits(), avail.to_bits()).hash(&mut h);
    if kid.node_id == 0 {
        (Rc::as_ptr(&kid.build) as *const () as usize).hash(&mut h);
    }
    for side in shapes.iter().flat_map(|s| [&s.0, &s.1]) {
        side.len().hash(&mut h);
        side.iter().for_each(|shape| shape.hash_bits().hash(&mut h));
    }
    h.finish()
}
