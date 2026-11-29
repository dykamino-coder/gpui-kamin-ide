//! Adapters for measured copies and leaf FCs.
use super::{Kid, Measurement, Plan, Space};

// Filling returns column geometry and continuation metadata together.
pub(crate) fn fill_measured(
    kids: &[Kid],
    target_at: &dyn Fn(usize) -> f32,
    space: Space,
    remeasure: &mut super::Remeasure<'_>,
) -> (usize, f32, Plan) {
    // Copy consumers keep their existing contract; token consumers propagate errors.
    fill_resumed(
        kids,
        &|col| crate::layout::fragment::token::Space {
            block_size: Some(target_at(col)),
            ..space.space
        },
        space,
        &|_, _| None,
        &mut |request| Measurement {
            copy: remeasure(request),
            inline: Default::default(),
        },
    )
    .expect("copy planner does not execute tokens")
}

#[allow(clippy::type_complexity)]
pub(crate) fn fill_resumed(
    kids: &[Kid],
    space_at: &dyn Fn(usize) -> crate::layout::fragment::token::Space,
    space: Space,
    leaf_at: &dyn Fn(
        usize,
        crate::layout::fragment::token::Space,
    ) -> Option<crate::layout::fragment::flow::blocks::leaf::Leaf>,
    remeasure: &mut super::ResumeMeasure<'_>,
) -> Result<(usize, f32, Plan), crate::layout::fragment::token::Error> {
    super::fill_continued(
        kids,
        space_at,
        space,
        &mut (),
        &mut |_, kid, col, offset, spaces| {
            if leaf_at(kid, spaces(col)).is_none() {
                return Ok(None);
            }
            crate::layout::fragment::flow::fragment_leaf(
                &|space| leaf_at(kid, space).expect("leaf consumer is stable"),
                kid,
                col,
                offset,
                spaces,
            )
            .map(Some)
        },
        &mut |_, request| remeasure(request),
    )
}
