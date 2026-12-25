//! Text columns share their source box; each column has its own fragment address.

use crate::dom::{Node, whitespace::is_blank};
use crate::layout::options::RenderOpts;
use crate::style::{computed::BoxStyle, values::value::Color};
use gpui::{AnyElement, IntoElement, ParentElement, Styled, div, px};

#[allow(clippy::too_many_arguments)]
pub(super) fn build_row(
    source_node: u64,
    first: usize,
    stretch: Option<f32>,
    gap: f32,
    rule: Option<(f32, Color)>,
    parts: Vec<Vec<Node>>,
    inherited: &BoxStyle,
    opts: &RenderOpts,
    used: usize,
    width: gpui::Pixels,
) -> AnyElement {
    let count = used.max(parts.len());
    let width_count = if used > 0 { used } else { count };
    let inner = ((f32::from(width) - gap * (width_count - 1) as f32) / width_count as f32).max(0.);
    let mut row = div().flex().flex_row().w(width).gap_x(px(gap)).relative();
    if let Some((rule_width, color)) = rule.filter(|(width, _)| *width > 0.) {
        if let Some(height) = stretch {
            row = row.min_h(px(height));
        }
        // CSS Multicol: rules separate columns with content and paint beneath it.
        let filled = parts
            .iter()
            .filter(|part| part.iter().any(|n| !is_blank(n)))
            .count()
            .min(count);
        for index in 0..filled.saturating_sub(1) {
            let center = inner * (index as f32 + 1.) + gap * index as f32 + gap / 2.;
            row = row.child(
                div()
                    .absolute()
                    .left(px(center - rule_width / 2.))
                    .top_0()
                    .bottom_0()
                    .w(px(rule_width))
                    .bg(color.to_hsla()),
            );
        }
    }
    for (index, part) in parts.into_iter().enumerate() {
        let mut fragment_opts: RenderOpts;
        let opts = if gpui::document_layout_naming() {
            fragment_opts = opts.clone();
            std::rc::Rc::make_mut(&mut fragment_opts.frag.fragment_path).extend([
                source_node,
                (first + index) as u64,
                0,
            ]);
            &fragment_opts
        } else {
            opts
        };
        row = row.child(crate::layout::retained::capture::build(
            opts,
            source_node,
            || {
                div()
                    .w(px(inner))
                    .flex_shrink_0()
                    .flex()
                    .flex_col()
                    .children(opts.cx.contracts.build.blocks(&part, inherited, opts))
                    .into_any_element()
            },
        ));
    }
    row.into_any_element()
}
