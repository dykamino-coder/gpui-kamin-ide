//! KaminIDE patch: the grid of tiles (`path_tiles`).

use super::{PathTile, Region, path_tiles, tile_size};

fn region(x: u32, y: u32, width: u32, height: u32) -> Region {
    Region { x, y, width, height }
}

#[test]
fn an_area_within_one_tile_is_drawn_once() {
    let area = region(1100, 530, 40, 20);
    let tiles: Vec<PathTile> = path_tiles(area).collect();
    assert_eq!(tiles, [PathTile { origin: (1024, 512), part: area }]);
    assert_eq!(tiles[0].local(), region(76, 18, 40, 20));
    assert_eq!(tile_size(area), (128, 64));
}

#[test]
fn every_pixel_lies_in_exactly_one_tile() {
    for area in [
        region(0, 0, 2342, 1250),
        region(1000, 500, 100, 100),
        region(1023, 511, 1, 1),
        region(1024, 512, 1024, 512),
    ] {
        let tiles: Vec<PathTile> = path_tiles(area).collect();
        let sum: u32 = tiles.iter().map(|t| t.part.width * t.part.height).sum();
        assert_eq!(sum, area.width * area.height, "{area:?}");
        let (width, height) = tile_size(area);
        assert!(width <= 1024 && height <= 512, "{area:?}");
        for tile in tiles {
            assert_eq!((tile.origin.0 % 1024, tile.origin.1 % 512), (0, 0));
            let local = tile.local();
            assert!(local.x + local.width <= width && local.y + local.height <= height);
        }
    }
}

#[test]
fn a_pixel_keeps_its_place_whatever_part_is_redrawn() {
    let whole = region(0, 0, 2000, 1000);
    let part = region(1500, 700, 8, 8);
    let place = |area: Region| {
        path_tiles(area)
            .find(|t| {
                let p = t.part;
                (p.x..p.x + p.width).contains(&1503) && (p.y..p.y + p.height).contains(&702)
            })
            .map(|t| (1503 - t.origin.0, 702 - t.origin.1))
    };
    assert_eq!(place(whole), place(part));
}