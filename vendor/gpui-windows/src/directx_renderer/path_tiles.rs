//! KaminIDE patch: the tiles a path batch is rasterized in.
//!
//! The multisampled intermediate takes 16 bytes a pixel. Sized to the window it
//! was the largest picture the program held, and one small curve anywhere was
//! enough to keep it. A batch is drawn tile after tile instead, each through the
//! same intermediate, so the intermediate never exceeds one tile.
//!
//! The tiles lie on a fixed grid of the target. A pixel is rasterized at the same
//! place of the intermediate in every frame, whatever part of the target the
//! frame redraws: a redrawn part has exactly the bytes of a whole redraw.

use super::*;

/// The largest intermediate: 8 MB of samples.
const TILE: (u32, u32) = (1024, 512);
/// The intermediate grows in these steps, so close sizes share one texture.
const STEP: u32 = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PathTile {
    /// Where the intermediate's corner lies in the target.
    pub(super) origin: (u32, u32),
    /// The part of the batch's area in this tile, in the target.
    pub(super) part: Region,
}

impl PathTile {
    /// The same part in the intermediate.
    pub(super) fn local(&self) -> Region {
        Region {
            x: self.part.x - self.origin.0,
            y: self.part.y - self.origin.1,
            ..self.part
        }
    }
}

/// The tiles `area` lies in, each pixel of it in exactly one.
pub(super) fn path_tiles(area: Region) -> impl Iterator<Item = PathTile> + Clone {
    let (right, bottom) = (area.x + area.width, area.y + area.height);
    (area.y / TILE.1..bottom.div_ceil(TILE.1)).flat_map(move |row| {
        (area.x / TILE.0..right.div_ceil(TILE.0)).map(move |column| {
            let origin = (column * TILE.0, row * TILE.1);
            let (x, y) = (area.x.max(origin.0), area.y.max(origin.1));
            PathTile {
                origin,
                part: Region {
                    x,
                    y,
                    width: right.min(origin.0 + TILE.0) - x,
                    height: bottom.min(origin.1 + TILE.1) - y,
                },
            }
        })
    })
}

/// The intermediate that holds every tile of `area`.
pub(super) fn tile_size(area: Region) -> (u32, u32) {
    path_tiles(area)
        .map(|tile| tile.local())
        .fold((0, 0), |(width, height), part| {
            (
                width.max((part.x + part.width).next_multiple_of(STEP)),
                height.max((part.y + part.height).next_multiple_of(STEP)),
            )
        })
}

/// The vertices of `paths` that `part` needs: from the first path that reaches
/// it to the last, as a start and a count. `None` when none does.
pub(super) fn vertices_within(
    paths: &[Path<ScaledPixels>],
    part: Region,
) -> Option<(u32, u32)> {
    let [left, top] = [part.x as f32, part.y as f32];
    let [right, bottom] = [(part.x + part.width) as f32, (part.y + part.height) as f32];
    let mut at = 0;
    let mut range: Option<(u32, u32)> = None;
    for path in paths {
        let bounds = path.clipped_bounds();
        let end = at + path.vertices.len() as u32;
        // Unknown bounds compare as false and reach every tile.
        let apart = bounds.origin.x.0 >= right
            || bounds.origin.y.0 >= bottom
            || bounds.origin.x.0 + bounds.size.width.0 <= left
            || bounds.origin.y.0 + bounds.size.height.0 <= top;
        if !apart && end > at {
            range = Some((range.map_or(at, |(start, _)| start), end));
        }
        at = end;
    }
    range.map(|(start, end)| (start, end - start))
}

#[cfg(test)]
#[path = "path_tiles_tests.rs"]
mod tests;