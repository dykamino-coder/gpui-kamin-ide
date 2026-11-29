//! Синхронный вход в построитель общей коробки с явным стеком.

use super::*;

pub(in crate::render) fn generic_box(
    e: &Element,
    merged: BoxStyle,
    inherited: &BoxStyle,
    opts: &RenderOpts,
    outer_space: Option<Rc<Nested>>,
) -> AnyElement {
    crate::layout::cx::heap_build::on_heap(|stack| {
        stack
            .enter(|stk| generic_box_stack(stk, e, merged, inherited, opts, outer_space))
            .finish()
    })
}
