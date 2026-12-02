//! KaminIDE patch: a scene's hold on the curve nodes it draws through, and
//! the one landing every copied command takes.
//!
//! A scene holds the node of every id its commands name (`SceneBook::curves`;
//! a reservoir's run holds its own), so a node lives exactly as long as some
//! paint draws through it. Paint copied from elsewhere lands through
//! `Scene::landing`: while a copy lands in another place (`ScrollBook::place`,
//! a `CurveLanding`), each id it names is drawn under that place's node
//! (`rerooted`); a copy in the same place names the same nodes and is left
//! as it is, without looking at its commands.

use super::{Curve, CurveId, rerooted};
use crate::ScrollNodeId;
use crate::scene::{PaintOperation, Primitive, Scene};

/// Paint landing in another place than the one it was drawn in: the curve
/// node of that place (`from`, moved as the copy is; none for a paint record,
/// which holds only its own boxes' curves) and of where it lands (`to`),
/// with the paint node open there (`level`, which a record's own curves take).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct CurveLanding {
    pub(crate) from: CurveId,
    pub(crate) to: CurveId,
    pub(crate) level: Option<ScrollNodeId>,
}

impl CurveLanding {
    /// `id` where it lands.
    pub(crate) fn land(&self, id: CurveId) -> CurveId {
        rerooted(id, self.from, self.to, self.level)
    }
}

/// KaminIDE patch: the curve `id` of paint copied `offset` away and landing
/// in `place`, as its primitives take it: moved with them
/// (`record::geometry`), then landed (`Scene::landing`). Every kept handle
/// of a curve (a scroll node's chain curve, a box run's) goes through here
/// at the point its paint is copied, so it names what its primitives do.
fn carried(id: CurveId, offset: crate::Point<crate::ScaledPixels>, place: Option<CurveLanding>) -> CurveId {
    let id = super::moved(id, offset);
    place.map_or(id, |place| place.land(id))
}

/// `carried` of a held curve, holding the result (the same hold if unchanged).
pub(crate) fn carried_curve(curve: &Curve, offset: crate::Point<crate::ScaledPixels>, place: Option<CurveLanding>) -> Curve {
    let id = carried(curve.id(), offset, place);
    if id == curve.id() { curve.clone() } else { Curve::of(id) }
}

impl Scene {
    /// Hold the node of `id` while this scene lives.
    pub(crate) fn keep_curve(&mut self, id: CurveId) {
        if id.is_none() || id.0 == self.book.last_curve {
            return;
        }
        self.book.last_curve = id.0;
        if !self.book.curves.contains_key(&id.0) {
            let curve = Curve::of(id);
            debug_assert_eq!(curve.id(), id, "a primitive names a freed curve node");
            self.book.curves.insert(id.0, curve);
        }
    }

    /// Hold the nodes `operation` names (a reservoir's run holds its own).
    pub(crate) fn keep_curves_of(&mut self, operation: &PaintOperation) {
        let id = match operation {
            PaintOperation::Primitive(primitive) => primitive.corner_clip().copied(),
            PaintOperation::Dormant(primitive) => primitive.corner_clip().copied(),
            PaintOperation::Reservoir(reservoir) => Some(reservoir.curve),
            _ => None,
        };
        if let Some(id) = id {
            self.keep_curve(id);
        }
    }

    /// KaminIDE patch: `operation` copied from another scene as it lands
    /// here: its group labels renumbered (`relabel`), and in another place
    /// (`ScrollBook::place`) each curve it names drawn under that place's
    /// node. Every landing path copies its commands through here.
    pub(crate) fn landing(&mut self, operation: PaintOperation) -> PaintOperation {
        let operation = self.relabel_owned(operation);
        match self.scroll.place {
            Some(place) => landed(operation, &place),
            None => operation,
        }
    }

    /// KaminIDE patch: the groups of `copy`, a record copied into this
    /// scene, landed in this scene's place as its own commands land
    /// (`landing`): their commands and finished instances, and the nodes
    /// they hold.
    pub(crate) fn land_group_curves(&self, copy: &mut Scene) {
        self.land_groups(&mut copy.groups);
    }

    /// KaminIDE patch: `groups` copied into this scene, landed in its place
    /// as the commands that composite them land (`landing`).
    pub(crate) fn land_groups(&self, groups: &mut [crate::scene::PaintGroup]) {
        let Some(place) = self.scroll.place else { return };
        for group in groups {
            group.scene_mut().land_finished(&place);
        }
    }

    /// This finished scene's curves landed by `place`.
    fn land_finished(&mut self, place: &CurveLanding) {
        let operations = std::mem::take(&mut self.paint_operations);
        self.paint_operations = operations.into_iter().map(|operation| landed(operation, place)).collect();
        macro_rules! land_all {
            ($($list:ident),*) => {$(
                for instance in &mut self.$list {
                    instance.corner_clip = place.land(instance.corner_clip);
                }
            )*};
        }
        land_all!(shadows, quads, paths, underlines, monochrome_sprites, subpixel_sprites, polychrome_sprites);
        self.book.curves.clear();
        self.book.last_curve = 0;
        let operations = std::mem::take(&mut self.paint_operations);
        operations.iter().for_each(|operation| self.keep_curves_of(operation));
        self.paint_operations = operations;
    }

    /// Whether this scene holds every curve node its commands name (tests).
    #[cfg(debug_assertions)]
    pub(crate) fn holds_its_curves(&self) -> bool {
        self.paint_operations.iter().all(|operation| {
            let id = match operation {
                PaintOperation::Primitive(primitive) => primitive.corner_clip().copied(),
                PaintOperation::Dormant(primitive) => primitive.corner_clip().copied(),
                PaintOperation::Reservoir(reservoir) => Some(reservoir.curve),
                _ => None,
            };
            id.is_none_or(|id| id.is_none() || self.book.curves.contains_key(&id.0))
        })
    }
}

/// `operation` drawn in the place `place` lands it in.
fn landed(mut operation: PaintOperation, place: &CurveLanding) -> PaintOperation {
    {
        match &mut operation {
            PaintOperation::Primitive(primitive) => land(primitive, &place),
            // A dormant command is shared with the frame it came from.
            PaintOperation::Dormant(primitive) => {
                if let Some(&id) = primitive.corner_clip()
                    && place.land(id) != id
                {
                    land(std::rc::Rc::make_mut(primitive), &place);
                }
            }
            // So is a reservoir's run: one whose curves land elsewhere is copied once.
            PaintOperation::Reservoir(reservoir) => {
                reservoir.curve = place.land(reservoir.curve);
                if let Some(run) = reservoir.run.landed(&place) {
                    reservoir.run = std::rc::Rc::new(run);
                }
            }
            _ => {}
        }
    }
    operation
}

/// `primitive`'s curve where it lands.
pub(crate) fn land(primitive: &mut Primitive, place: &CurveLanding) {
    if let Some(slot) = primitive.corner_clip_mut() {
        *slot = place.land(*slot);
    }
}
