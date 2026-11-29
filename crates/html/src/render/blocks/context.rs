//! Доступные размеры детей: CSS-вход или явные размеры продолжения.

use crate::dom::Node;
use crate::layout::block::{available_height, available_width, sizing::BoxDimensions};
use crate::layout::options::RenderOpts;
use crate::style::computed::{BoxStyle, Display};
use crate::style::values::value::Len;
use gpui::AnyElement;

pub(crate) async fn blocks_stack(
    stk: &mut reblessive::Stk,
    nodes: &[Node],
    inherited: &BoxStyle,
    opts: &RenderOpts,
) -> Vec<AnyElement> {
    let sizes = BoxDimensions::from_computed(inherited);
    super::stack(stk, nodes, inherited, sizes, opts, false).await
}

pub(crate) async fn blocks_stack_with_dimensions(
    stk: &mut reblessive::Stk,
    nodes: &[Node],
    inherited: &BoxStyle,
    sizes: BoxDimensions,
    opts: &RenderOpts,
) -> Vec<AnyElement> {
    super::stack(stk, nodes, inherited, sizes, opts, false).await
}

/// Дети блока вне общего стека сборки: свой стек и свои факты длин (а вне
/// рендера — и поддеревьев). Сброс фактов едет в той же копии опций, что и
/// размеры детей.
pub(crate) fn blocks(nodes: &[Node], inherited: &BoxStyle, opts: &RenderOpts) -> Vec<AnyElement> {
    let sizes = BoxDimensions::from_computed(inherited);
    crate::layout::cx::heap_build::on_heap(|stack| {
        stack
            .enter(|stk| super::stack(stk, nodes, inherited, sizes, opts, true))
            .finish()
    })
}

pub(super) fn child_options(
    inherited: &BoxStyle,
    sizes: &BoxDimensions,
    opts: &RenderOpts,
    fresh: bool,
) -> RenderOpts {
    let outer = &opts.cx.constraints;
    // Explicit percentages also resolve in flex/grid items, whose automatic
    // stretch width is unknown here. Do not give auto items that fallback.
    // Table cells and inline-blocks defer this width to layout; reading the
    // unused basis here would make their retained contents follow the window.
    let percentage_width = matches!(
        inherited.reset_box_layout.display,
        None | Some(Display::Block | Display::ListItem | Display::Flex | Display::Grid)
    ) && matches!(sizes.preferred[0], Some(Len::Pct(_) | Len::Calc(_)));
    let resolve_basis = percentage_width
        && (matches!(sizes.preferred[0], Some(Len::Calc(_)))
            || matches!(
                inherited.reset_box_layout.display,
                Some(Display::Flex | Display::Grid)
            ));
    let basis = resolve_basis
        .then(|| outer.avail_w().or_else(|| outer.cb_width()))
        .flatten();
    let mut resolved = *sizes;
    if let Some(Len::Calc(id)) = resolved.preferred[0]
        && let Some((pct, px)) = crate::style::values::value::calc_get(id, opts.cx.vcx()).pct_px()
        && let Some(width) = if pct == 0.0 {
            Some(px)
        } else {
            basis.map(|w| w * pct + px)
        }
    {
        resolved.preferred[0] = Some(Len::Px(width.max(0.0)));
    }
    let sizes = &resolved;
    let cb_width = if matches!(
        inherited.reset_box_layout.display,
        Some(Display::Flex | Display::Grid)
    ) {
        // Record an outside-width dependency only if this definite basis
        // actually depends on it; auto item widths remain unknown.
        outer.with_avail_w(|width| {
            available_width::containing_with_dimensions(inherited, sizes, width.or(basis))
        })
    } else {
        match sizes.preferred[0] {
            Some(Len::Px(width)) if width > 0.0 => Some(width),
            _ => None,
        }
    };
    let avail_h = outer.with_avail_w(|avail_w| {
        available_height::inner_with_dimensions(
            inherited,
            sizes,
            outer.avail_h,
            avail_w,
            opts.viewport.1,
        )
    });
    opts.inner_value(|cx| {
        if fresh {
            cx.contracts.lengths = Default::default();
        }
        if cb_width.is_some() {
            cx.constraints.set_cb_width(cb_width);
        }
        cx.constraints.derive_avail_w(percentage_width, |outer| {
            available_width::inner_with_dimensions(inherited, sizes, outer)
        });
        cx.constraints.avail_h = avail_h;
        cx.constraints.cell_bfc = false;
    })
}
