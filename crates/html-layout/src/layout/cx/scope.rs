//! The stacking context that a box under construction belongs to (CSS 2.1
//! Appendix E), and whether it lies inside the containing block of the box.
//! The value is copied, so a subtree built later keeps it.

use crate::dom::Element;
use crate::style::computed::BoxStyle;
use crate::style::computed::stacking::{fixed_cb_layer_box, holds_levels};

/// The nearest box around that holds stack levels; none is the root context.
#[derive(Clone, Copy, Default)]
pub struct Context(Option<Holder>);

#[derive(Clone, Copy)]
struct Holder {
    /// The containing block around the holder (`nearest_cb_index`); none when
    /// the holder is a containing block itself.
    within: Option<u16>,
    contains_fixed: bool,
}

/// The containing block of an out-of-flow box.
#[derive(Clone, Copy)]
pub enum Container {
    Initial,
    /// The nearest ancestor that contains `position: fixed`.
    Fixed,
    /// The nearest positioned ancestor, by `nearest_cb_index`.
    Nearest(u16),
}

impl Context {
    /// Inside a stacking context other than the root one.
    pub fn nested(self) -> bool {
        self.0.is_some()
    }

    /// The context of the descendants of `e`, a child of `parent`, if `e` holds
    /// their stack levels; otherwise they belong to the context around it.
    pub fn of(e: &Element, parent: &BoxStyle) -> Option<Self> {
        let own = BoxStyle::shared(e.style.used());
        holds_levels(&own, parent).then(|| Self::enter(&own, parent))
    }

    fn enter(own: &BoxStyle, parent: &BoxStyle) -> Self {
        let contains = crate::text::inline::establishes_cb(own);
        Self(Some(Holder {
            within: (!contains)
                .then(|| crate::layout::positioned::containing_block::nearest_cb_index(parent)),
            contains_fixed: fixed_cb_layer_box(own),
        }))
    }

    /// The context lies inside `container`: the boxes of the context that are
    /// laid out there are still painted in it, not where the container paints.
    pub fn inside(self, container: Container) -> bool {
        self.0.is_some_and(|holder| match container {
            Container::Initial => true,
            Container::Fixed => !holder.contains_fixed,
            Container::Nearest(index) => holder.within == Some(index),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style::computed::{Computed, Position};

    fn style(edit: impl FnOnce(&mut Computed)) -> BoxStyle {
        let mut computed = Computed::default();
        edit(&mut computed);
        BoxStyle::new(computed)
    }

    #[test]
    fn a_context_that_contains_a_box_is_not_inside_its_container() {
        let parent = style(|_| {});
        let isolated = style(|c| c.reset_effects.isolate = Some(true));
        let layered = style(|c| {
            c.reset_positioned.position = Some(Position::Relative);
            c.reset_positioned.z_index = Some(0);
        });
        let around = crate::layout::positioned::containing_block::nearest_cb_index(&parent);
        let root = Context::default();
        assert!(!root.nested() && !root.inside(Container::Initial));
        let isolated = Context::enter(&isolated, &parent);
        assert!(isolated.inside(Container::Nearest(around)));
        assert!(isolated.inside(Container::Fixed) && isolated.inside(Container::Initial));
        // The box between the two is the container itself.
        assert!(!isolated.inside(Container::Nearest(around + 1)));
        let layered = Context::enter(&layered, &parent);
        assert!(!layered.inside(Container::Nearest(around + 1)));
        assert!(layered.inside(Container::Fixed));
    }
}
