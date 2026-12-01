//! Копирование неизменяемых команд с явным переносом и выходным clip.

use super::*;

pub(super) mod geometry;

impl Scene {
    pub(crate) fn copy_record(
        &self,
        offset: Point<ScaledPixels>,
        clip: Option<Bounds<ScaledPixels>>,
    ) -> Self {
        let mut scene = self.copy_commands(offset, clip);
        // The compositor keeps dependencies flat, children before parents.
        scene.groups = self.groups.iter().map(|group| Self::copy_group(group, group.scene.copy_commands(offset, None), offset)).collect();
        scene
    }

    pub(super) fn copy_group(group: &PaintGroup, scene: Scene, offset: Point<ScaledPixels>) -> PaintGroup {
        PaintGroup {
            scene: std::rc::Rc::new(scene),
            bounds: geometry::bounds(group.bounds, offset),
            blur_radius: group.blur_radius,
            blend: group.blend,
            polygon: group.polygon.iter().map(|p| *p + offset).collect(),
            polygon_inverse: group.polygon_inverse,
            mask: group.mask.clone(),
            mask_bounds: geometry::bounds(group.mask_bounds, offset),
            mask_once: group.mask_once,
            mask_clip: group.mask_clip.map(|mut b| {
                b[0] += offset.x.0;
                b[1] += offset.y.0;
                b
            }),
            projection: group.projection.map(|m| geometry::projection(m, offset)),
            plane: group.plane.clone(),
            fragments: group.fragments.iter().map(|fragment| {
                fragment.iter().map(|p| *p + offset).collect()
            }).collect(),
            label_dropped: group.label_dropped,
            host_quad: group.host_quad.clone(),
            // Its anchor stays: the offset moved the content, and the
            // next sample moves the transform by it.
            live: group.live.clone(),
        }
    }

    fn copy_commands(
        &self,
        offset: Point<ScaledPixels>,
        clip: Option<Bounds<ScaledPixels>>,
    ) -> Self {
        // KaminIDE patch: the copy keeps the recorded orders and grafts the
        // record's bounds tree moved and clipped the same way, instead of
        // inserting every primitive into a new tree (`Scene::copy_grafted`).
        let mut scene = self.copy_grafted(offset, clip, |command| match command {
            PaintOperation::Primitive(primitive) => geometry::primitive(primitive, offset, clip),
            PaintOperation::StartLayer(b, _) => *b = geometry::bounds(*b, offset),
            _ => {},
        });
        scene.hoisted_backdrops = self.hoisted_backdrops.iter().map(|surface| {
            let mut surface = surface.clone();
            surface.bounds = geometry::bounds(surface.bounds, offset);
            geometry::mask(&mut surface.content_mask, offset, clip);
            surface
        }).collect();
        scene.finish();
        scene
    }
}
