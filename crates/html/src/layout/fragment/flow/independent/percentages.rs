//! Проценты normal flow разрешаются от исходного CB до MaxContent-меры копий.

use crate::dom::{Element, Node};
use crate::layout::block::sizing::BoxDimensions;
use crate::layout::block::{available_height, available_width};
use crate::layout::options::RenderOpts;
use crate::style::computed::{BoxStyle, Computed, Display, Position};
use crate::style::values::value::Len;
mod pages;
pub(crate) use pages::PagePercentages;

pub(crate) fn page_percentages(
    nodes: &[Node],
    parent: &BoxStyle,
    opts: &RenderOpts,
) -> (Vec<Node>, PagePercentages) {
    crate::style::cascade::materialize::materialize(nodes, parent.style_rc(), opts.cx.vcx());
    let contexts = PagePercentages::collect(nodes, parent, opts);
    let nodes = nodes
        .iter()
        .map(|n| match n {
            Node::Element(e)
                if !matches!(
                    e.style.used().reset_positioned.position,
                    Some(Position::Absolute | Position::Fixed)
                ) =>
            {
                Node::Element(block_percentages(e, parent, opts))
            }
            other => other.clone(),
        })
        .collect();
    (nodes, contexts)
}

fn block_percentages(e: &Element, parent: &BoxStyle, opts: &RenderOpts) -> Element {
    let mut parent = parent.clone();
    parent.resolve_viewport(opts.viewport, opts.cx.vcx());
    let constraints = &opts.cx.constraints;
    let height = if parent.reset_context.icb {
        Some(opts.viewport.1)
    } else {
        available_height::inner(
            &parent,
            constraints.avail_h,
            constraints.avail_w(),
            opts.viewport.1,
        )
    };
    let width = if parent.reset_context.icb {
        Some(opts.viewport.0)
    } else {
        available_width::inner(&parent, constraints.avail_w())
    };
    resolve(e, &parent, height, width, opts)
}

/// Колонка передаёт размер исходного CB отдельно от доступного остатка.
pub(crate) fn column_percentages(
    nodes: &[Node],
    parent: &BoxStyle,
    width: Option<f32>,
    opts: &RenderOpts,
) -> Vec<Node> {
    let mut ordinary = parent.clone();
    ordinary.resolve_viewport(opts.viewport, opts.cx.vcx());
    ordinary.reset_fragmentation.column_count = None;
    ordinary.reset_fragmentation.column_width = None;
    // The outer width is read only when the height depends on it.
    let height = opts.cx.constraints.with_avail_w(|avail_w| {
        available_height::inner(
            &ordinary,
            opts.cx.constraints.avail_h,
            avail_w,
            opts.viewport.1,
        )
    });
    column_percentages_in(nodes, parent, height, width, opts)
}

pub(crate) fn column_percentages_in(
    nodes: &[Node],
    parent: &BoxStyle,
    height: Option<f32>,
    width: Option<f32>,
    opts: &RenderOpts,
) -> Vec<Node> {
    nodes
        .iter()
        .map(|n| match n {
            Node::Element(e)
                if !e.inline && !crate::layout::box_kind::out_of_flow(&e.style.used()) =>
            {
                // Процентная высота использует content box многоколоночника,
                // ширина — колонку (Blink ColumnPercentageResolutionSize).
                Node::Element(resolve(e, parent, height, width, opts))
            }
            other => other.clone(),
        })
        .collect()
}

fn resolve(
    e: &Element,
    parent: &BoxStyle,
    height: Option<f32>,
    width: Option<f32>,
    opts: &RenderOpts,
) -> Element {
    let mut element = e.clone();
    let mut used = crate::style::cascade::materialize::box_style(parent, &e.style, opts.cx.vcx());
    used.resolve_viewport(opts.viewport, opts.cx.vcx());
    // Физическая height вертикальной коробки — её строчная ось;
    // процент разрешает вертикальная раскладка, а не блочная цепочка CSS2.
    if used.wm().vertical() {
        return element;
    }
    let base = if used.reset_context.root_box {
        Some(opts.viewport.1)
    } else {
        height
    };
    // CSS2 §10.1: обычный inline не образует CB для процентной высоты.
    // Наследование стиля проходит через него, геометрическая база — нет.
    if transparent(e) {
        element.children = e
            .children
            .iter()
            .map(|n| match n {
                Node::Element(k) if percentage_child(k) => {
                    Node::Element(gpui::descend(|| resolve(k, &used, height, width, opts)))
                }
                other => other.clone(),
            })
            .collect();
        return element;
    }
    freeze(element.style.used_mut(), base);
    freeze(&mut used, base);
    // Flex/grid/table вычисляют определённость размеров своих items собственным
    // алгоритмом; CSS2 §10.5 относится здесь к детям блочного содержащего блока.
    if matches!(
        used.reset_box_layout.display,
        None | Some(Display::Block | Display::ListItem | Display::Contents | Display::InlineBlock)
    ) && !used.wm().vertical()
        && used.reset_fragmentation.column_count.is_none()
        && used.reset_fragmentation.column_width.is_none()
    {
        let sizes = BoxDimensions::for_element(e, &used);
        let next_height =
            available_height::inner_with_dimensions(&used, &sizes, height, width, opts.viewport.1);
        let next_width = available_width::inner_with_dimensions(&used, &sizes, width);
        element.children = e
            .children
            .iter()
            .map(|n| match n {
                Node::Element(k) if percentage_child(k) => Node::Element(gpui::descend(|| {
                    resolve(k, &used, next_height, next_width, opts)
                })),
                other => other.clone(),
            })
            .collect();
    }
    element
}

// CSS2 §9.2.1.1: анонимная копия не меняет процентный CB float.
// Positioned-коробки разрешают проценты своим алгоритмом, float — обычным CB.
fn percentage_child(e: &Element) -> bool {
    !matches!(
        e.style.used().reset_positioned.position,
        Some(Position::Absolute | Position::Fixed)
    )
}

fn transparent(e: &Element) -> bool {
    crate::layout::box_kind::real_inline(e)
        && !crate::layout::box_kind::out_of_flow(&e.style.used())
}

fn freeze(style: &mut Computed, base: Option<f32>) {
    if let Some(Len::Pct(k)) = style.reset_box_layout.height {
        style.reset_box_layout.height = base.map(|h| Len::Px(k * h));
    }
    // CSS2 §10.7: при неопределённом CB процентный min-height равен 0,
    // max-height — none. Min-height родителя не делает его height определённым.
    if let Some(Len::Pct(k)) = style.reset_box_layout.min_height {
        style.reset_box_layout.min_height = Some(Len::Px(base.map_or(0.0, |h| k * h)));
    }
    if let Some(Len::Pct(k)) = style.reset_box_layout.max_height {
        style.reset_box_layout.max_height = base.map(|h| Len::Px(k * h));
    }
}

#[cfg(test)]
mod tests;
