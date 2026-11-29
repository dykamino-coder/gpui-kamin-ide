//! Generic code that is shared between multiple layout algorithms
pub(crate) mod alignment;
pub(crate) mod sizing_keyword;

#[cfg(feature = "content_size")]
pub(crate) mod scrollable_overflow;

pub(crate) mod aspect_ratio_constraints;

/// KaminIDE patch: the physical axes of the box of `style` that run from their end (the scroll
/// origin sits at the right or bottom edge, CSS Writing Modes 4 §6, CSS Overflow 3 §2.3): from
/// its writing-mode flow, or, without one, from `direction`. A block flow's logical frame has no
/// flow of its own: there its inline axis runs as its `direction` says and its block axis down.
pub(crate) fn scroll_reversed(style: &impl crate::style::CoreStyle) -> crate::geometry::Size<bool> {
    #[cfg(feature = "block_layout")]
    if let Some(flow) = style.block_flow() {
        return crate::geometry::Size {
            width: if flow.vertical { flow.block_reverse } else { flow.inline_reverse },
            height: flow.vertical && flow.inline_reverse,
        };
    }
    crate::geometry::Size { width: style.direction().is_rtl(), height: false }
}
