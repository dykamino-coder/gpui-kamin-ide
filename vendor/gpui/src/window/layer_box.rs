//! KaminIDE patch: the own paint of a box in a scene layer, and its later
//! recording into the box's run (`scene::layer::boxes`).
//!
//! A host repaints a box whose painted values changed and whose layout did
//! not by painting only the box's own commands again, in the paint state the
//! first recording saved; the layer replaces the box's
//! run with them (`SceneLayer::replace_box`). Neither the box's descendants
//! nor its neighbours paint again, and the frame that shows the layer copies
//! none of its primitives.

use super::scene_layer::LayerRecording;
use super::*;
use crate::scene::{BoxEnv, LayerHandle, LayerPainter, Primitive, RunPainter};
use crate::{PaintTraversal, Style};

impl Window {
    /// Record the painter that produced the run alongside its geometry and commands.
    pub(crate) fn with_run<R>(
        &mut self,
        owner: u32,
        bounds: Bounds<Pixels>,
        painter: RunPainter,
        f: impl FnOnce(&mut Self) -> R,
    ) -> R {
        let hover = self.run_hover.take();
        if owner == 0 || self.layer_recording.is_none() {
            return self.with_paint_owner(owner, f);
        }
        let env = BoxEnv {
            bounds,
            mask: self.content_mask(),
            transformation: self.current_transformation(),
            opacity: self.element_opacity(),
            rem_size: self.rem_size(),
            exact: self.raster_frame.exact_bounds.filter(|(snapped, _)| *snapped == bounds).map(|(_, exact)| exact),
            fill: None,
            layer: None,
            painter,
            hover,
            scroll: self.next_frame.scene_node(self.scale_factor()),
        };
        let area = self.box_area(&env);
        if hover.is_some()
            && !self.next_frame.scene.in_group
            && self.next_frame.scene.segment_capture.is_none()
            && matches!(painter, RunPainter::Box(crate::scene::BoxContents::Own))
        {
            // A reservoir copies primitive commands immutably. Keep paint
            // affected by hover behind its own mutable handle instead, so a
            // later hit test can repaint it without rebuilding its ancestors.
            // The outer layer command owns the scroll placement and clip;
            // its editable contents must not inherit that node a second time.
            let mut env = env;
            env.scroll = None;
            let (result, mut scene) = self.with_isolated_scene_runs(true, |window| {
                window.next_frame.scene.scroll.record_base = Some(window.next_frame.scroll_paint.open.len());
                window.next_frame.scene.open_box(owner, area, env);
                let result = window.with_paint_owner(owner, f);
                let range = window.next_frame.scene.close_box();
                if let Some(range) = range {
                    window
                        .next_frame
                        .scene
                        .book
                        .group_runs
                        .as_mut()
                        .unwrap()
                        .push(range);
                }
                result
            });
            let boxes = scene.book.group_runs.take().unwrap_or_default();
            let layer =
                LayerHandle::new(crate::scene::SceneLayer::finish_hover(scene, Vec::new(), boxes));
            layer.0.prepared.set(true);
            let bounds = layer.content().bounds().unwrap_or(area);
            let scale = self.scale_factor();
            self.next_frame.with_scene_node(scale, |scene| {
                scene.insert_layer(&layer, bounds);
            });
            return result;
        }
        if !self.next_frame.scene.open_box(owner, area, env) {
            if let Some(why) = self.next_frame.scene.run_refusal() {
                crate::scene::no_run::note(owner, why);
            }
            // A partial set of runs cannot represent all paint for this owner.
            self.unhold_owner(owner);
            return self.with_paint_owner(owner, f);
        }
        let result = self.with_paint_owner(owner, f);
        let range = self.next_frame.scene.close_box();
        // A paint record keeps the run for its placements (`scene::layer::placed`).
        if let (Some(range), Some(runs)) = (&range, self.next_frame.scene.book.record_runs.as_mut()) {
            runs.boxes.push(range.clone());
        } else if let (Some(range), Some(runs)) = (&range, self.next_frame.scene.book.group_runs.as_mut()) {
            runs.push(range.clone());
        } else if let (Some(range), Some(recording)) = (range, self.layer_recording.as_mut()) {
            recording.boxes.push(range);
        }
        result
    }

    /// Where the host places the fill of `style` in `bounds`; a box recorded
    /// again takes the bounds its first recording placed, the host's raster
    /// frame of that paint being gone.
    /// A first recording places every fill on its own bounds: a box painted
    /// per fragment (`BoxPainter`) has one fill per fragment.
    pub(crate) fn box_fill_bounds(&self, style: &Style, bounds: Bounds<Pixels>) -> Bounds<Pixels> {
        if let Some(fill) = self.box_fill {
            return fill;
        }
        self.render_context::<PaintTraversal>()
            .map_or(bounds, |host| (host.fill_bounds)(style, bounds, self))
    }

    /// Keep the fill bounds of the box whose own paint is open, painted or
    /// not. A second fill (the box painted per fragment) is no one fill a
    /// later recording could restore: the run is then not replaceable.
    pub(crate) fn note_box_fill(&mut self, style: &Style, bounds: Bounds<Pixels>) {
        if self.box_fill.is_none() && self.next_frame.scene.box_open() {
            let fill = self.box_fill_bounds(style, bounds);
            self.next_frame.scene.note_open_box_fill(fill);
        }
    }

    /// The border box of `env` placed on the screen, in device pixels.
    fn box_area(&self, env: &BoxEnv) -> Bounds<ScaledPixels> {
        let scale = self.scale_factor();
        let quad = Quad {
            transformation: env.transformation,
            bounds: env.bounds.scale(scale),
            content_mask: env.mask.scale(scale),
            ..Default::default()
        };
        if env.hover.is_some() {
            // An inactive hover can paint nothing. Keep its full border box
            // so a prepared, initially off-screen painter still has a slot.
            crate::scene::placed_bounds(&Primitive::Quad(quad))
        } else {
            crate::scene::ink_of(&Primitive::Quad(quad))
        }
    }

    /// Paint the own commands of box `owner` in `layer` again with `paint`
    /// (given the border box), in the paint state of its recording, and
    /// replace its runs with them, ordered as a paint from scratch orders them. `None`, with the layer as it
    /// was for the box's runs not yet replaced, when the box has no
    /// replaceable run or the new commands would need another order; then
    /// the host paints the layer again. `Some(moved)`: whether paint
    /// commands after a run moved (ranges recorded in the layer are void).
    pub fn rerecord_layer_box(
        &mut self,
        layer: &LayerHandle,
        owner: u32,
        cx: &mut App,
        mut paint: impl FnMut(&mut Self, &mut App, Bounds<Pixels>),
    ) -> Option<bool> {
        self.rerecord_runs(layer, owner, cx, LayerPainter::Box, |w, cx, env| paint(w, cx, env.bounds))
    }

    /// Record the runs of box `owner` again, each with `paint` in the paint
    /// state of its recording: the box's own painter's runs (`band` false,
    /// outside stacking layers) or the pieces of its band (`band`, in the
    /// stacking layer of their line).
    pub(crate) fn rerecord_runs(
        &mut self,
        layer: &LayerHandle,
        owner: u32,
        cx: &mut App,
        painter: LayerPainter,
        mut paint: impl FnMut(&mut Self, &mut App, &BoxEnv),
    ) -> Option<bool> {
        if self.layer_recording.is_some() || !layer.accepts(owner, painter) {
            crate::scene::no_run::note(owner, "run does not accept the requested painter");
            return None;
        }
        let runs: Vec<usize> = {
            let content = layer.0.content.borrow();
            content.runs_of(owner).collect()
        };
        let mut moved = false;
        for at in runs {
            let (area, mut env, placed, pivot) = {
                let content = layer.0.content.borrow();
                let b = &content.boxes[at];
                (b.area, b.env, b.placed, content.run_pivot(at))
            };
            // The run now records the hover the box shows now.
            env.hover = env.hover.map(|(id, _)| (id, self.hover_shown(id, cx)));
            // A run in a stacking layer keeps the layer's order
            // (`SceneLayer::plan_layer_run`): only band pieces are there.
            let (scene, bindings) = self.paint_box_run(owner, area, (env, pivot), cx, &mut paint);
            // A run placed from a paint record: the new commands are placed the same way.
            let (scene, bindings) = match placed {
                Some(placed) => crate::scene::place_run(scene, bindings, placed).or_else(|| {
                    crate::scene::no_run::note(owner, "replacement run could not be placed");
                    None
                })?,
                None => (scene, bindings),
            };
            let mut current = layer.0.content.borrow_mut();
            let (damage, shifted) = if current.boxes[at].group.is_some() {
                // The layer is held by no frame (a grouped layer is copied
                // into frames), so this takes no copy of its top commands.
                Rc::make_mut(&mut *current).replace_group_run(at, scene, bindings)?
            } else {
                let plan = current.check_box(at, &scene)?;
                Rc::make_mut(&mut *current).replace_box(at, scene, bindings, plan)
            };
            moved |= shifted;
            // The run shows the hover it was painted with now.
            if current.boxes[at].env.hover != env.hover {
                Rc::make_mut(&mut *current).boxes[at].env.hover = env.hover;
            }
            drop(current);
            if let Some(rect) = damage {
                let old = layer.0.damage.get();
                layer
                    .0
                    .damage
                    .set(Some(old.map_or(rect, |d| d.union(&rect))));
            }
            crate::scene::layer_counters::BOXES_RERECORDED
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        Some(moved)
    }

    /// Whether a box shows its hover style over hitbox `id`, as its paint
    /// decides it (`Interactivity::compute_style`).
    pub(crate) fn hover_shown(&self, id: crate::HitboxId, cx: &App) -> bool {
        !cx.has_active_drag() && !self.last_input_was_touch() && id.is_hovered(self)
    }

    /// Whether box `owner`, recorded in `layer` with a hover style, shows it
    /// now: `None` when no run of the box was painted with one. A host that
    /// records the box again paints the style this names
    /// (`rerecord_layer_box`); a run whose answer differs from the one it was
    /// painted with shows another hover than the screen (`hover_changed`).
    pub fn layer_box_hover(&self, layer: &LayerHandle, owner: u32, cx: &App) -> Option<bool> {
        let content = layer.0.content.borrow();
        let id = content.runs_of(owner).find_map(|at| content.boxes[at].env.hover)?.0;
        Some(self.hover_shown(id, cx))
    }

    /// The boxes of `layer` whose runs show another hover than they would
    /// paint now, in paint order, each once: the pointer entered or left them
    /// since (`Interactivity` notifies on that transition). A host records
    /// them again before the frame replays the layer (`rerecord_layer_box`),
    /// as Blink restyles the element whose hover state changed
    /// (`Element::SetHovered`) and repaints only its display items.
    pub fn layer_hover_changes(&self, layer: &LayerHandle, cx: &App) -> Vec<u32> {
        let mut owners: Vec<u32> = Vec::new();
        for layer in super::hover_layers::hover_layers(layer) {
            let content = layer.0.content.borrow();
            for &at in content.hover_runs() {
                let run = &content.boxes[at as usize];
                if let Some((id, shown)) = run.env.hover
                    && self.hover_shown(id, cx) != shown
                    && owners.last() != Some(&run.owner)
                {
                    owners.push(run.owner);
                }
            }
        }
        owners
    }

    /// Paint one run of box `owner` into a scratch scene, in `env`, through
    /// `pivot` (the transform pivot its marks kept, `Scene::run_pivot`).
    pub(super) fn paint_box_run(
        &mut self,
        owner: u32,
        area: Bounds<ScaledPixels>,
        (env, pivot): (BoxEnv, Option<Rc<crate::TransformPivot>>),
        cx: &mut App,
        paint: &mut impl FnMut(&mut Self, &mut App, &BoxEnv),
    ) -> (Scene, Vec<crate::scene::Binding>) {
        let recording = Box::new(LayerRecording {
            bindings: Vec::new(),
            boxes: Vec::new(),
            unheld: Vec::new(),
            source: None,
        });
        let mut state = (Scene::default(), Some(recording));
        mem::swap(&mut self.next_frame.scene, &mut state.0);
        mem::swap(&mut self.layer_recording, &mut state.1);
        let phase = self.invalidator.phase();
        self.invalidator.set_phase(DrawPhase::Paint);
        self.content_mask_stack.push(env.mask);
        let opacity = mem::replace(&mut self.element_opacity, env.opacity);
        // A run painted under a transformation paints again under it.
        let unit = env.transformation == TransformationMatrix::unit();
        let restored = if unit { Vec::new() } else { vec![env.transformation] };
        let transforms = mem::replace(&mut self.transformation_stack, restored);
        // Under the scroll node of its recording, through the flat transform
        // its marks kept: marked, clipped and pivoted as that paint was.
        // An unmarked run is local to its enclosing layer or paint record;
        // a node open at the replacement site does not own its commands.
        self.next_frame.scene.scroll.record_base = Some(self.next_frame.scroll_paint.open.len());
        self.next_frame.scene.scroll.rerecord = env.scroll;
        let pivot = mem::replace(&mut self.transform_pivot, pivot.filter(|p| p.matrix() == env.transformation));
        self.box_fill = env.fill;
        // The unrounded box its border snapping read when it was recorded.
        let exact = mem::replace(&mut self.raster_frame.exact_bounds, env.exact.map(|exact| (env.bounds, exact)));
        self.next_frame.scene.open_box(owner, area, env);
        self.with_rem_size(Some(env.rem_size), |window| {
            window.with_paint_owner(owner, |window| paint(window, cx, &env))
        });
        self.next_frame.scene.close_box();
        self.raster_frame.exact_bounds = exact;
        self.box_fill = None;
        self.transform_pivot = pivot;
        self.next_frame.scene.scroll.rerecord = None;
        self.transformation_stack = transforms;
        self.element_opacity = opacity;
        self.content_mask_stack.pop();
        self.invalidator.set_phase(phase);
        mem::swap(&mut self.next_frame.scene, &mut state.0);
        mem::swap(&mut self.layer_recording, &mut state.1);
        let bindings = state.1.map_or_else(Vec::new, |r| r.bindings);
        (state.0, bindings)
    }
}
