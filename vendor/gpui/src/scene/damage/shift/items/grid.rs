//! Spatial cells for comparing a transferred frame.

use super::*;

/// Cells of a `cols`×`rows` grid with the items that may write in each (CSR).
pub(in crate::scene::damage::shift) fn bin(
    items: &[Item],
    cols: u32,
    rows: u32,
) -> (Vec<u32>, Vec<u32>) {
    let tile = DAMAGE_TILE as f32;
    let span = |a: &Area| {
        let c0 = (a[0] / tile).floor().clamp(0.0, (cols - 1) as f32) as u32;
        let r0 = (a[1] / tile).floor().clamp(0.0, (rows - 1) as f32) as u32;
        let c1 = ((a[2] / tile).ceil().clamp(1.0, cols as f32) as u32).max(c0 + 1);
        let r1 = ((a[3] / tile).ceil().clamp(1.0, rows as f32) as u32).max(r0 + 1);
        (c0, r0, c1, r1)
    };
    let mut starts = vec![0u32; (cols * rows) as usize + 1];
    for item in items {
        let (c0, r0, c1, r1) = span(&item.area);
        for r in r0..r1 {
            for c in c0..c1 {
                starts[(r * cols + c) as usize + 1] += 1;
            }
        }
    }
    for t in 0..(cols * rows) as usize {
        starts[t + 1] += starts[t];
    }
    let mut fill = starts.clone();
    let mut entries = vec![0u32; starts[(cols * rows) as usize] as usize];
    for (k, item) in items.iter().enumerate() {
        let (c0, r0, c1, r1) = span(&item.area);
        for r in r0..r1 {
            for c in c0..c1 {
                let t = (r * cols + c) as usize;
                entries[fill[t] as usize] = k as u32;
                fill[t] += 1;
            }
        }
    }
    (starts, entries)
}
