//! KaminIDE patch: the place of a box in its parent.

use super::{LayoutId, TaffyLayoutEngine};
use taffy::{Layout, Position};

impl TaffyLayoutEngine {
    /// Where `layout`, the last layout of `id`, stands in the parent of `id`.
    /// Taffy places an absolute box in its containing block, which is the parent
    /// unless that is static (`crate::Position::Static`).
    pub(super) fn place_in_parent(&self, id: LayoutId, layout: &Layout) -> [f32; 2] {
        let mut at = [layout.location.x, layout.location.y];
        let position = |id| self.taffy.style(id).map(|s| s.position).ok();
        if position(id.into()) != Some(Position::Absolute) {
            return at;
        }
        let mut parent = self.parent_in_pass(id.into());
        while let Some(node) = parent.filter(|&p| position(p) == Some(Position::Static)) {
            parent = self.parent_in_pass(node);
            // The root of a tree is the containing block of what nothing else holds.
            if parent.is_none() {
                break;
            }
            let between = self.taffy.unrounded_layout(node).location;
            at = [at[0] - between.x, at[1] - between.y];
        }
        at
    }
}

#[cfg(test)]
mod tests {
    use crate::{
        AvailableSpace, Position, Style, TestAppContext, px, relative, size,
        taffy::TaffyLayoutEngine,
    };

    #[gpui::test]
    fn an_absolute_box_under_a_static_one_stands_in_the_positioned_ancestor(
        cx: &mut TestAppContext,
    ) {
        let cx = cx.add_empty_window();
        cx.update(|window, app| {
            let mut engine = TaffyLayoutEngine::new();
            let scale = window.scale_factor();
            let dot = Style {
                position: Position::Absolute,
                inset: crate::Edges {
                    right: px(0.).into(),
                    bottom: px(0.).into(),
                    ..crate::Edges::auto()
                },
                size: size(px(8.).into(), px(8.).into()),
                ..Default::default()
            };
            let dot = engine.request_layout(&dot, px(16.), scale, &[]);
            let mut wrapper = dot;
            for _ in 0..2 {
                let style = Style {
                    position: Position::Static,
                    size: size(relative(1.).into(), px(20.).into()),
                    padding: crate::Edges {
                        left: px(3.).into(),
                        ..Default::default()
                    },
                    ..Default::default()
                };
                wrapper = engine.request_layout(&style, px(16.), scale, &[wrapper]);
            }
            let item = Style {
                padding: crate::Edges::all(px(10.).into()),
                size: size(px(100.).into(), px(60.).into()),
                ..Default::default()
            };
            let item = engine.request_layout(&item, px(16.), scale, &[wrapper]);
            let space = size(AvailableSpace::MaxContent, AvailableSpace::MaxContent);
            engine.compute_layout(item, space, window, app);
            let bounds = engine.layout_bounds(dot, scale);
            assert_eq!(bounds.origin, crate::point(px(92.), px(52.)));
            assert_eq!(
                engine.final_layout(dot, engine.layout_tree_id(), scale).map(|l| l.normal.origin),
                Some(bounds.origin)
            );
        });
    }
}
