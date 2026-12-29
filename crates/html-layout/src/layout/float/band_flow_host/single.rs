//! Единственный float без обтекания: тот же shrink-to-fit в общем дереве layout.

use super::*;
use gpui::px;

/// CSS 2.1 §10.3.5: поперечный auto-размер flex-элемента с start-выравниванием
/// равен shrink-to-fit. Без соседей не нужны полосы и независимые деревья проб.
pub(super) async fn build(
    stk: &mut reblessive::Stk,
    e: &Element,
    inherited: &BoxStyle,
    opts: &RenderOpts,
) -> Option<AnyElement> {
    let host = e.marks.shape_flow?;
    if host.count != 1
        || host.wm.vertical()
        || opts.frag.watch.is_some()
        || opts.cx.clamp_measure().is_some()
    {
        return None;
    }
    let mut children = e
        .children
        .iter()
        .filter(|n| !matches!(n, Node::Text(t) if crate::dom::whitespace::blank_text(t)));
    let Node::Element(node) = children.next()? else {
        return None;
    };
    if children.next().is_some() || margin_offset(node) != 0. {
        return None;
    }
    let c = node.style.used();
    let side = c.reset_box_layout.float.filter(|f| *f != 0)?;
    let zero = |v| matches!(v, None | Some(Len::Px(0.0)) | Some(Len::Pct(0.0)));
    // Доли и особые форматирующие контексты пока требуют ширины из плана полос.
    let absolute = |v| matches!(v, None | Some(Len::Auto) | Some(Len::Px(_)));
    if own_layout_mode(&c)
        || replaced_tag(node)
        || c.reset_box_layout.display == Some(Display::ListItem)
        || c.wm().vertical()
        || c.clamp_lines().is_some()
        || c.clamp_by_height()
        || ![
            c.reset_box_layout.margin.top,
            c.reset_box_layout.margin.right,
            c.reset_box_layout.margin.bottom,
            c.reset_box_layout.margin.left,
        ]
        .into_iter()
        .all(zero)
        || ![
            c.reset_box_layout.width,
            c.reset_box_layout.height,
            c.reset_box_layout.min_width,
            c.reset_box_layout.max_width,
            c.reset_box_layout.min_height,
            c.reset_box_layout.max_height,
            c.reset_box_layout.padding.top,
            c.reset_box_layout.padding.right,
            c.reset_box_layout.padding.bottom,
            c.reset_box_layout.padding.left,
        ]
        .into_iter()
        .all(absolute)
    {
        return None;
    }
    let mut copy = node.clone();
    let c = copy.style.used_mut();
    c.reset_box_layout.float = None;
    c.reset_context.floated_box = true;
    c.reset_flex.flex_shrink = Some(0.0);
    c.reset_context.band_kid = true;
    c.reset_box_layout.clear = None;
    c.reset_box_layout.margin = Default::default();
    c.reset_context.flow_root = Some(true);
    let mut parent = inherited.clone();
    if let Some(h) = host.cbh {
        parent.reset_box_layout.height = Some(Len::Px(h));
    }
    if let Some(w) = host.cbw {
        parent.reset_box_layout.width = Some(Len::Px(w));
    }
    let child_opts = opts.inner(|cx| cx.clamp.build = cx.clamp.build.bfc());
    let child =
        super::float_box::float_box_stack(stk, &copy, node, 0.0, &parent, &child_opts).await;
    let child = opts
        .cx
        .contracts
        .build
        .effects(child, Effect::OutlineScope(&opts.cx.deferred.paint));
    let mut frame = frame(side, child);
    if e.marks.inflow_height {
        frame = frame.h(px(0.0));
    }
    if host.icb {
        frame = frame.w_full();
    }
    Some(opts.cx.contracts.build.effects(
        frame.into_any_element(),
        Effect::OutlineFlow(&opts.cx.deferred.paint),
    ))
}

#[test_pub]
fn frame(side: i8, child: AnyElement) -> gpui::Div {
    let mut frame = gpui::div().flex().flex_col().child(child);
    // Физические стороны Computed: -1 — left, +1 — right.
    frame = if side < 0 {
        frame.items_start()
    } else {
        frame.items_end()
    };
    crate::hooks::paint_atomic(frame)
}
