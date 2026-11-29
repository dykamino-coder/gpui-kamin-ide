//! Hit-test the planned geometry before deciding whether retained paint can replay.

use super::*;

impl Window {
    /// Evaluate hover-dependent paint against the hitboxes a scroll replay
    /// will place. The ordinary frame hit test still runs after prepaint;
    /// this scoped view lets a host refuse replay before copying its ranges.
    pub fn with_scroll_replay_hover<R>(
        &mut self,
        plan: &ScrollReplay,
        f: impl FnOnce(&mut Self) -> R,
    ) -> R {
        let frame = &self.rendered_frame;
        let position = self.mouse_position;
        let hit = frame.hit_test_with(|index, hitbox, scope| {
            let mark = frame.scroll_hitboxes.binary_search_by_key(&(index as u32), |m| m.index)
                .ok().map(|at| &frame.scroll_hitboxes[at]);
            let mut placed;
            let hitbox = match mark.and_then(|mark| {
                plan.by_id.get(&mark.node).map(|&at| (mark, plan.nodes[at]))
            }) {
                Some((mark, node)) => {
                    placed = hitbox.clone();
                    placed.bounds.origin += node.shift;
                    let mut own = mark.own;
                    own.origin += node.shift;
                    placed.content_mask.bounds = own.intersect(&node.clip);
                    &placed
                }
                None => hitbox,
            };
            hit_transform::HitScope::hitbox_contains(scope, hitbox, position)
        });
        let old = mem::replace(&mut self.mouse_hit_test, hit);
        self.with_restore(old, |window, old| {
            mem::swap(&mut window.mouse_hit_test, old);
        }, f).0
    }
}
