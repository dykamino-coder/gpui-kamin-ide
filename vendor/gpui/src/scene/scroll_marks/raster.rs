//! Select commands within exposed strips without changing their masks.

use super::*;

impl Run {
    /// Append the primitives `chain` shows with the run moved by `shift`, in
    /// paint order, each moved and drawn with (own + shift) ∩ chain.
    pub(super) fn draw(
        &self,
        shift: Point<ScaledPixels>,
        raised: DrawOrder,
        chain: Bounds<ScaledPixels>,
        out: &mut Vec<PaintOperation>,
    ) {
        self.draw_selected(shift, raised, chain, &[chain], out);
    }

    pub(crate) fn draw_regions(
        &self,
        shift: Point<ScaledPixels>,
        chain: Bounds<ScaledPixels>,
        regions: &[Bounds<ScaledPixels>],
        out: &mut Vec<PaintOperation>,
    ) {
        self.draw_selected(shift, 0, chain, regions, out);
    }

    fn draw_selected(
        &self,
        shift: Point<ScaledPixels>,
        raised: DrawOrder,
        chain: Bounds<ScaledPixels>,
        regions: &[Bounds<ScaledPixels>],
        out: &mut Vec<PaintOperation>,
    ) {
        // The clip in the run's coordinates, as tiles.
        let back = point(ScaledPixels(-shift.x.0), ScaledPixels(-shift.y.0));
        let seen: Vec<_> = regions
            .iter()
            .map(|r| record::geometry::bounds(*r, back))
            .collect();
        let mask = record::geometry::bounds(chain, back);
        let tile = |value: ScaledPixels, from: ScaledPixels| ((value.0 - from.0) / TILE).floor();
        let mut picked: Vec<u32> = self.spread.clone();
        for seen in &seen {
            let (left, right) = (
                tile(seen.left(), self.origin.x),
                tile(seen.right(), self.origin.x),
            );
            let (top, bottom) = (
                tile(seen.top(), self.origin.y),
                tile(seen.bottom(), self.origin.y),
            );
            if right >= 0.
                && bottom >= 0.
                && (left as usize) < self.columns
                && (top as usize) < self.rows
                && !seen.is_empty()
            {
                let clamp = |value: f32, count: usize| (value.max(0.) as usize).min(count - 1);
                for row in clamp(top, self.rows)..=clamp(bottom, self.rows) {
                    let cells = row * self.columns;
                    let (from, to) = (
                        cells + clamp(left, self.columns),
                        cells + clamp(right, self.columns),
                    );
                    picked.extend_from_slice(
                        &self.tiled[self.cells[from] as usize..self.cells[to + 1] as usize],
                    );
                }
            }
        }
        // Indices are paint order: sorting restores it, the grid only selects.
        picked.sort_unstable();
        picked.dedup();
        for index in picked {
            let item = &self.items[index as usize];
            if !self.live
                && !seen
                    .iter()
                    .any(|r| !self.coverage[index as usize].intersect(r).is_empty())
            {
                continue;
            }
            match item.piece {
                Piece::Layer(_) => {
                    let start = out.len();
                    for inner in
                        &self.items[index as usize..(item.end as usize).max(index as usize + 1)]
                    {
                        inner.draw(shift, raised, mask, out);
                    }
                    {
                        // Text layers order their contents as one unit. Their
                        // bounds include overflowing descendants, also without a matrix.
                        let mut open: Vec<(usize, Option<Bounds<ScaledPixels>>)> = Vec::new();
                        for at in start..out.len() {
                            match &out[at] {
                                PaintOperation::StartLayer(..) => open.push((at, None)),
                                PaintOperation::Primitive(p) => {
                                    let bounds =
                                        placed_bounds(p).intersect(&p.content_mask().bounds);
                                    if !bounds.is_empty() {
                                        for (_, ink) in &mut open {
                                            *ink =
                                                Some(ink.map_or(bounds, |ink| ink.union(&bounds)));
                                        }
                                    }
                                }
                                PaintOperation::Layer(layer) => {
                                    if !layer.bounds.is_empty() {
                                        for (_, ink) in &mut open {
                                            *ink = Some(ink.map_or(layer.bounds, |ink| {
                                                ink.union(&layer.bounds)
                                            }));
                                        }
                                    }
                                }
                                PaintOperation::EndLayer => {
                                    if let Some((begin, ink)) = open.pop() {
                                        if let PaintOperation::StartLayer(bounds, _) =
                                            &mut out[begin]
                                        {
                                            *bounds = ink.unwrap_or_default();
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                }
                _ => item.draw(shift, raised, mask, out),
            }
        }
    }
}
