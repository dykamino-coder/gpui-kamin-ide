//! Compare backgrounds whose pixels follow the transferred content.

use super::*;

impl Moved<'_> {
    /// Two plain fills of one paint, each covering `p` (a stationary page
    /// background under a scroller: equal wherever both cover the cell).
    pub(super) fn same_fill(&self, x: Item, y: Item, p: [u32; 4]) -> bool {
        let mask = (1 << KIND_SHIFT) - 1;
        let (mut a, mut b) = (
            x.scene.quads[(x.entry & mask) as usize],
            y.scene.quads[(y.entry & mask) as usize],
        );
        if !clipped::plain(&a) || !clipped::plain(&b) {
            return false;
        }
        b.bounds = at(b.bounds, self.d);
        self.cut(&mut a.content_mask);
        self.shift(&mut b.content_mask);
        let visible = |q: &Quad| q.bounds.intersect(&q.content_mask.bounds);
        if !covers(visible(&a), p) || !covers(visible(&b), p) {
            return false;
        }
        let mut same = b;
        (same.bounds, same.content_mask, same.order) = (a.bounds, a.content_mask, a.order);
        same == a
    }
}
