//! A spatial index of immutable scroll layer commands.

use super::*;

// Keep the same conservative transfer contract as damage::shift::Moved.
pub(super) fn transferable(p: &Primitive) -> bool {
    use crate::color::BackgroundTag;
    match p {
        Primitive::Surface(_) => false,
        Primitive::Path(p) => p.color_mapping.is_none(),
        Primitive::Quad(q) => matches!(
            q.background.tag,
            BackgroundTag::Solid
                | BackgroundTag::LinearGradient
                | BackgroundTag::RadialGradient
                | BackgroundTag::AnalyticGradient
        ),
        _ => true,
    }
}

pub(super) fn retained_operation(op: &PaintOperation) -> bool {
    match op {
        PaintOperation::Primitive(p) => transferable(p),
        PaintOperation::Dormant(p) => transferable(p),
        PaintOperation::Reservoir(r) => r.run.retainable,
        _ => true,
    }
}

impl Run {
    pub(super) fn new(
        node: ScrollNodeId,
        items: Vec<Item>,
        images: image_resources::ImageResources,
    ) -> Self {
        let live = items.iter().any(|item| item.pivot.is_some());
        let retainable = !live
            && !items
                .iter()
                .any(|i| match &i.piece {
                    Piece::Primitive(p) => !transferable(p),
                    Piece::Prepared { content, .. } => content.copied()
                        || !content.scene.paint_operations.iter().all(retained_operation),
                    _ => false,
                });
        let mut textures: Vec<_> = items
            .iter()
            .filter_map(|i| match &i.piece {
                Piece::Primitive(Primitive::PolychromeSprite(s)) => Some(s.tile.texture_id.index),
                _ => None,
            })
            .collect();
        for item in &items {
            if let Piece::Prepared { content, .. } = &item.piece {
                textures.extend(content.scene.polychrome_sprites.iter().map(|s| s.tile.texture_id.index));
            }
        }
        textures.sort_unstable();
        textures.dedup();
        // The grid and the tree hold the top commands: a layer stands for
        // what it holds, as `Scene::packed` and the bounds tree see it.
        let mut top = Vec::with_capacity(items.len());
        let mut at = 0;
        while at < items.len() {
            top.push(at as u32);
            at = match items[at].piece {
                Piece::Layer(_) => (items[at].end as usize).max(at + 1),
                _ => at + 1,
            };
        }
        let mut coverage: Vec<_> = items.iter()
            .map(|item| item.placed.intersect(&item.own))
            .collect();
        for &index in &top {
            let item = &items[index as usize];
            if matches!(item.piece, Piece::Layer(_)) {
                // push_layer groups draw order; it never clips overflow. A
                // strip can show a child while missing the layer's own box.
                coverage[index as usize] = items[index as usize..item.end as usize]
                    .iter()
                    .filter(|inner| matches!(inner.piece, Piece::Primitive(_) | Piece::Prepared { .. }))
                    .map(|inner| inner.placed.intersect(&inner.own))
                    .filter(|bounds| !bounds.is_empty())
                    .reduce(|a, b| a.union(&b))
                    .unwrap_or_default();
            }
        }
        let area = top
            .iter()
            .map(|&at| coverage[at as usize])
            .reduce(|a, b| a.union(&b));
        let area = area.unwrap_or_default();
        // Damage uses raster ink, including gaussian tails and antialiased
        // edges. The ordering/grid bounds above describe command geometry.
        let ink = items.iter().filter_map(|item| {
            let (bounds, margin) = match &item.piece {
                Piece::End => return None,
                Piece::Primitive(Primitive::Shadow(s)) if s.inset != 0 => (s.element_bounds, 1.),
                Piece::Primitive(Primitive::Shadow(s)) =>
                    (s.bounds, 3. * s.blur_radius.0.max(0.) + 1.),
                Piece::Primitive(Primitive::Underline(u)) =>
                    (item.placed, u.thickness.0.max(0.) + 1.),
                _ => (item.placed, 1.),
            };
            Some(bounds.dilate(ScaledPixels(margin)).intersect(&item.own))
        }).reduce(|a, b| a.union(&b)).unwrap_or_default();
        let tile = |value: ScaledPixels, from: ScaledPixels| {
            ((value.0 - from.0) / TILE).floor().max(0.) as usize
        };
        let columns = tile(area.right(), area.left()) + 1;
        let rows = tile(area.bottom(), area.top()) + 1;
        let span = |bounds: &Bounds<ScaledPixels>| {
            let (left, right) = (
                tile(bounds.left(), area.left()),
                tile(bounds.right(), area.left()).min(columns - 1),
            );
            let (top, bottom) = (
                tile(bounds.top(), area.top()),
                tile(bounds.bottom(), area.top()).min(rows - 1),
            );
            (left, right, top, bottom)
        };
        let mut counts = vec![0u32; columns * rows + 1];
        let mut spread = Vec::new();
        let reach: Vec<_> = top
            .iter()
            .map(|&index| {
                let shown = coverage[index as usize];
                let (left, right, top, bottom) = span(&shown);
                let wide =
                    live || shown.is_empty() || (right - left + 1) * (bottom - top + 1) > SPREAD;
                if wide {
                    spread.push(index);
                } else {
                    for row in top..=bottom {
                        for column in left..=right {
                            counts[row * columns + column + 1] += 1;
                        }
                    }
                }
                (wide, left, right, top, bottom)
            })
            .collect();
        for cell in 1..counts.len() {
            counts[cell] += counts[cell - 1];
        }
        let mut fill = counts.clone();
        let mut tiled = vec![0u32; *counts.last().unwrap_or(&0) as usize];
        for (&index, &(wide, left, right, top, bottom)) in top.iter().zip(&reach) {
            if wide {
                continue;
            }
            for row in top..=bottom {
                for column in left..=right {
                    let cell = row * columns + column;
                    tiled[fill[cell] as usize] = index;
                    fill[cell] += 1;
                }
            }
        }
        let rects = top
            .iter()
            .map(|&at| &items[at as usize])
            .map(|item| (item.placed.intersect(&item.own), item.order() / ORDER_STEP))
            .filter(|(rect, _)| !rect.is_empty())
            .collect();
        let mut tree = crate::bounds_tree::BoundsTree::packed(rects, |coordinate| coordinate.0);
        tree.freeze();
        let tree = std::rc::Rc::new(tree);
        Run {
            node,
            ink,
            images,
            textures,
            retainable,
            paths: items
                .iter()
                .any(|i| match &i.piece {
                    Piece::Primitive(Primitive::Path(_)) => true,
                    Piece::Prepared { content, .. } => !content.scene.paths.is_empty(),
                    _ => false,
                }),
            items,
            coverage,
            origin: area.origin,
            columns,
            rows,
            cells: counts,
            tiled,
            spread,
            live,
            tree,
        }
    }
}
