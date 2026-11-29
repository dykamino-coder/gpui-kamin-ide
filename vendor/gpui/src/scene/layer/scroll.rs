//! A retained scroll layer expands commands only when rasterizing.

use super::{LayerHandle, SceneLayer};
use crate::scene::{Bounds, Point, ScaledPixels, Scene, scroll_marks::Run};
use std::{
    cell::OnceCell,
    ops::{Deref, DerefMut},
    rc::Rc,
};

#[cfg(test)]
mod tests;

pub(crate) struct ScrollSource {
    pub(crate) run: Rc<Run>,
    pub(crate) shift: Point<ScaledPixels>,
    pub(crate) chain: Bounds<ScaledPixels>,
    strip: OnceCell<Strip>,
}

struct Strip {
    regions: Vec<Bounds<ScaledPixels>>,
    scene: Scene,
}

/// Ordinary layers own a finished scene; a scroll layer materializes its
/// complete scene only for a backend that cannot raster a damaged strip.
pub(crate) struct LayerScene {
    ready: OnceCell<Scene>,
    scroll: Option<ScrollSource>,
}

impl LayerScene {
    pub(crate) fn into_scene(self) -> Scene {
        self.ready.into_inner().unwrap_or_else(|| {
            let scroll = self.scroll.expect("a lazy scroll layer");
            scroll.raster(&[scroll.chain])
        })
    }
}

impl From<Scene> for LayerScene {
    fn from(scene: Scene) -> Self {
        Self {
            ready: OnceCell::from(scene),
            scroll: None,
        }
    }
}

impl Deref for LayerScene {
    type Target = Scene;
    fn deref(&self) -> &Scene {
        self.ready.get_or_init(|| {
            let scroll = self.scroll.as_ref().expect("a lazy scroll layer");
            scroll.raster(&[scroll.chain])
        })
    }
}

impl DerefMut for LayerScene {
    fn deref_mut(&mut self) -> &mut Scene {
        let _ = self.deref();
        self.scroll = None;
        self.ready.get_mut().expect("materialized before a write")
    }
}

impl ScrollSource {
    pub(crate) fn bounds(&self) -> Bounds<ScaledPixels> {
        Bounds {
            origin: self.run.ink.origin + self.shift,
            size: self.run.ink.size,
        }.intersect(&self.chain)
    }

    fn raster(&self, regions: &[Bounds<ScaledPixels>]) -> Scene {
        super::super::scroll_marks::diagnostics::note(
            if regions == [self.chain] { 7 } else { 8 }, 1,
        );
        let mut ops = Vec::new();
        self.run
            .draw_regions(self.shift, self.chain, regions, &mut ops);
        super::super::scroll_marks::diagnostics::note(9, ops.len());
        let mut scene = Scene::default();
        for op in ops {
            scene.replay_image_operation(op, &self.run.images);
        }
        scene.finish();
        scene
    }
}

impl SceneLayer {
    pub(crate) fn scrolling(
        run: Rc<Run>,
        shift: Point<ScaledPixels>,
        chain: Bounds<ScaledPixels>,
    ) -> LayerHandle {
        let bounds = Bounds { origin: run.ink.origin + shift, size: run.ink.size }.intersect(&chain);
        LayerHandle::new(Self {
            scene: LayerScene {
                ready: OnceCell::new(),
                scroll: Some(ScrollSource {
                    run,
                    shift,
                    chain,
                    strip: OnceCell::new(),
                }),
            },
            id: super::next_id(),
            version: 0,
            bounds: Some(bounds),
            bindings: Vec::new(),
            boxes: Vec::new(),
            by_owner: OnceCell::new(),
            hovers: OnceCell::new(),
        })
    }

    pub(crate) fn scroll_source(&self) -> Option<&ScrollSource> {
        self.scene.scroll.as_ref()
    }

    /// Commands that can reach the damaged regions. Selection does not cut
    /// primitive masks: the backend scissor preserves whole-frame edge pixels.
    pub fn scene_within(&self, regions: &[[f32; 4]]) -> &Scene {
        let Some(scroll) = self.scroll_source() else {
            return self.scene();
        };
        let regions: Vec<_> = regions
            .iter()
            .map(|r| {
                Bounds {
                    origin: crate::point(ScaledPixels(r[0]), ScaledPixels(r[1])),
                    size: crate::size(ScaledPixels(r[2] - r[0]), ScaledPixels(r[3] - r[1])),
                }
                .intersect(&scroll.chain)
            })
            .filter(|r| !r.is_empty())
            .collect();
        let strip = scroll.strip.get_or_init(|| Strip {
            scene: scroll.raster(&regions),
            regions: regions.clone(),
        });
        // A later draw can expose more than the first draw of this layer.
        // Its cached strip is usable only while it covers the new request.
        if regions
            .iter()
            .all(|r| strip.regions.iter().any(|s| r.intersect(s) == *r))
        {
            &strip.scene
        } else {
            self.scene()
        }
    }

    /// Whether this layer samples a texture selected by the backend. Scroll
    /// sources keep that inventory once, without expanding their commands.
    pub fn samples_texture(&self, selected: &impl Fn(u32) -> bool) -> bool {
        if let Some(scroll) = self.scroll_source() {
            return scroll.run.textures.iter().copied().any(selected);
        }
        fn samples(scene: &Scene, selected: &impl Fn(u32) -> bool) -> bool {
            scene
                .polychrome_sprites
                .iter()
                .any(|s| selected(s.tile.texture_id.index))
                || scene.groups.iter().any(|g| samples(&g.scene, selected))
                || (0..scene.layer_count())
                    .filter_map(|i| scene.layer(i))
                    .any(|l| l.samples_texture(selected))
        }
        samples(self.scene(), selected)
    }

    /// Whether the layer can raster lazily from a scroll source.
    pub fn is_scroll_layer(&self) -> bool {
        self.scroll_source().is_some()
    }

    /// Retention of the path intermediate follows all content, even when
    /// this frame's exposed strip contains no paths.
    pub fn has_paths(&self) -> bool {
        if let Some(scroll) = self.scroll_source() {
            return scroll.run.paths;
        }
        fn has_paths(scene: &Scene) -> bool {
            !scene.paths.is_empty()
                || scene.groups.iter().any(|g| has_paths(&g.scene))
                || (0..scene.layer_count())
                    .filter_map(|i| scene.layer(i))
                    .any(|l| l.has_paths())
        }
        has_paths(self.scene())
    }

    pub(crate) fn counted_primitives(&self) -> usize {
        self.scroll_source()
            .map_or_else(|| self.scene.primitive_count(), |s| s.run.items.len())
    }
}
