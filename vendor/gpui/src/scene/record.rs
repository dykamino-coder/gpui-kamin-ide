//! РљРѕРїРёСЂРѕРІР°РЅРёРµ РЅРµРёР·РјРµРЅСЏРµРјС‹С… РєРѕРјР°РЅРґ СЃ СЏРІРЅС‹Рј РїРµСЂРµРЅРѕСЃРѕРј Рё РІС‹С…РѕРґРЅС‹Рј clip.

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
            PaintOperation::Layer(op) if offset != Point::default() || clip.is_some() => {
                if let Some(cell) = op.cell.upgrade() {
                    let content = cell.content.borrow().clone();
                    let copied = content.copy_hover_paint(offset, clip).unwrap_or_else(|| {
                        SceneLayer::finish(content.scene.copy_record(offset, clip), Vec::new(), Vec::new())
                    });
                    let handle = LayerHandle::new(copied);
                    handle.0.prepared.set(cell.prepared.get());
                    op.cell = std::rc::Rc::downgrade(&handle.0);
                    op.retained = Some(handle);
                    op.bounds = geometry::bounds(op.bounds, offset);
                    if let Some(clip) = clip { op.bounds = op.bounds.intersect(&clip); }
                }
            }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ContentMask, Quad, point, size};

    fn rect(y: f32) -> Bounds<ScaledPixels> {
        Bounds::new(point(ScaledPixels(0.), ScaledPixels(y)),
            size(ScaledPixels(100.), ScaledPixels(20.)))
    }

    #[test]
    fn a_copied_slot_keeps_its_publication_and_a_shift_copies_its_child_geometry() {
        let slot = LayerHandle::pending_subtree(rect(6000.));
        let mut source = Scene::default();
        source.scroll.open = Some((crate::ScrollNodeId(1, 0), rect(6000.)));
        source.insert_layer(&slot, rect(6000.));
        source.scroll.open = None;
        source.finish();
        let copy = source.copy_record(Point::default(), None);
        let PaintOperation::Layer(op) = &copy.paint_operations[0] else { panic!("slot expected") };
        assert!(std::rc::Rc::ptr_eq(&op.cell.upgrade().unwrap(), &slot.0),
            "an unmoved copy must retain the live publication slot");
        let mut child = Scene::default();
        child.insert_primitive(Quad { bounds: rect(6000.),
            content_mask: ContentMask { bounds: rect(6000.) },
            background: crate::red().into(), ..Default::default() });
        child.finish();
        slot.publish_subtree(child);
        assert!(source.layer(0).unwrap().scene().paint_operations.is_empty(),
            "the already submitted frame keeps its original content");
        let shifted = copy.copy_record(point(ScaledPixels(0.), ScaledPixels(-6000.)), Some(rect(0.)));
        assert_eq!(shifted.scroll_check(&(0..1), std::iter::once(0..1)), Ok(()),
            "a placed preparation subtree must allow the next scroll replay");
        let scene = shifted.layer(0).unwrap().scene();
        assert_eq!(scene.quads.len(), 1);
        assert_eq!(crate::scene::placed_bounds(&scene.quads[0].clone().into()), rect(0.));
        assert_eq!(crate::scene::placed_bounds(&slot.content().scene().quads[0].clone().into()), rect(6000.));
        drop(source);
        drop(shifted);
        drop(slot);
        assert_eq!(copy.scroll_check(&(0..1), std::iter::once(0..1)), Ok(()),
            "the scene owns a published subtree after the preparation job and tree are gone");
    }

    #[test]
    fn a_record_marks_its_preparation_slots_where_it_lands() {
        let slot = LayerHandle::pending_subtree(rect(6000.));
        let mut record = Scene::default();
        record.insert_layer(&slot, rect(6000.));
        record.finish();
        for grouped in [false, true] {
            let mut scene = Scene::default();
            scene.scroll.open = Some((crate::ScrollNodeId(1, 0), rect(0.)));
            if grouped {
                scene.push_layer(rect(0.));
            }
            let start = scene.paint_operations.len();
            scene.replay_record(&record);
            let end = scene.paint_operations.len();
            if grouped {
                scene.pop_layer();
            }
            scene.scroll.open = None;
            scene.finish();
            assert_eq!(end - start, 1);
            assert_eq!(
                scene.scroll_check(&(start..end), std::iter::once(start..end)),
                Ok(())
            );
        }
    }

    #[test]
    fn empty_prepared_layers_do_not_mark_the_next_command() {
        let slot = LayerHandle::pending_subtree(rect(6000.));
        let mut scene = Scene::default();
        scene.scroll.open = Some((crate::ScrollNodeId(1, 0), rect(0.)));
        let mut empty = rect(0.);
        empty.size.height = ScaledPixels(0.);
        for _ in 0..3 {
            scene.insert_layer(&slot, empty);
        }
        assert!(scene.scroll.marks.is_empty());
        assert!(scene.paint_operations.is_empty());
        scene.insert_layer(&slot, rect(6000.));
        scene.scroll.open = None;
        scene.finish();
        assert_eq!(scene.scroll.marks.len(), 1);
        assert_eq!(scene.scroll_check(&(0..1), std::iter::once(0..1)), Ok(()));
        let mut next = Scene::default();
        next.replay(0..1, &scene);
        next.finish();
        assert_eq!(next.scroll.marks.len(), 1);
        assert_eq!(next.scroll_check(&(0..1), std::iter::once(0..1)), Ok(()));
    }

}
