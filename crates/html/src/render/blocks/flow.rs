//! Цикл по детям блока: строчные прогоны, блочные дети, позиционированные (blocks_flow).

use crate::layout::options::RenderOpts;
use crate::render::paragraph::route::paint_inline_step7;
use crate::style::computed::BoxStyle;
mod inline_node;
pub(super) use inline_node::{inline_node, pinned};

mod element;
mod leaf;
mod trim;
pub(super) use element::paint_element;

use crate::dom::Node;
use gpui::AnyElement;

#[allow(clippy::too_many_arguments)]
pub(super) async fn blocks_flow(
    stk: &mut reblessive::Stk,
    nodes: &[Node],
    run_breaks: Vec<usize>,
    mut out: Vec<AnyElement>,
    mut letter_scope: crate::render::first_letter_scope::Scope,
    inherited: &BoxStyle,
    opts: &RenderOpts,
    ordered_context: bool,
    under_tf: bool,
    frame: std::rc::Rc<std::cell::Cell<crate::interactive::sticky::element::StickyFrame>>,
) -> Vec<AnyElement> {
    let vcx = opts.cx.vcx();
    // "Is there such a sibling later" answered for the whole list at once.
    let nodes = &crate::layout::positioned::predicates::Siblings::new(nodes);
    // Запросы среза строк (`text::line_trim`): свой контейнер адресует их
    // владельцам строк до раскладки детей, а сам забирает адресованные ему.
    let owner = inherited.self_node;
    let own_requests = trim::register(nodes, inherited, opts, ordered_context);
    let trim_own;
    let child_opts;
    let opts = if own_requests.is_empty()
        && !opts
            .cx
            .inline
            .trim_requests
            .iter()
            .any(|q| q.owner == owner)
    {
        trim_own = crate::text::line_trim::Trim::default();
        opts
    } else {
        let mut requests: Vec<_> = opts.cx.inline.trim_requests.iter().copied().collect();
        requests.extend(own_requests);
        trim_own = crate::text::line_trim::take(&requests, owner);
        requests.retain(|q| q.owner != owner);
        child_opts = opts.inner_value(|cx| cx.inline.trim_requests = std::rc::Rc::new(requests));
        &child_opts
    };
    // Поток `body` с повтором устоявшихся блоков (`layout::reuse`).
    let reuse = opts
        .cx
        .contracts
        .reuse
        .as_ref()
        .and_then(|r| r.claim(inherited, opts));
    let last_element = nodes.iter().rposition(|n| matches!(n, Node::Element(_)));
    let mut first_element = true;
    let mut late_layer =
        crate::layout::positioned::layer_scope::LayerScope::late(&opts.cx.position.state);
    let mut first_para = true;
    // The open inline run is always `nodes[start..idx]`: its nodes are not
    // cloned into a separate list, the paragraph gets a slice of the children.
    let mut start = 0;
    for (idx, n) in nodes.iter().enumerate() {
        if run_breaks.contains(&idx) && start < idx {
            let taken = &nodes[start..idx];
            start = idx;
            let t = trim::para_flags(trim_own, std::mem::take(&mut first_para), false);
            out.push(paint_inline_step7(
                letter_scope.paragraph(
                    taken,
                    inherited,
                    &opts.inner_value(|cx| cx.inline.trim_para = Some((owner, t))),
                ),
                taken,
                opts,
            ));
        }
        let is_inline = inline_node(n, inherited, ordered_context, &nodes[start..idx]);
        if is_inline {
            if let Some(flow) = &reuse {
                flow.built(n);
            }
            continue;
        }
        let taken = &nodes[start..idx];
        start = idx + 1;
        if !taken.is_empty() {
            let t = trim::para_flags(
                trim_own,
                std::mem::take(&mut first_para),
                trim::rest_is_empty(&nodes[idx..]),
            );
            out.push(paint_inline_step7(
                letter_scope.paragraph(
                    taken,
                    inherited,
                    &opts.inner_value(|cx| cx.inline.trim_para = Some((owner, t))),
                ),
                taken,
                opts,
            ));
        }
        // Positioned boxes with `z-index: auto` paint IN TREE ORDER (CSS 2.1
        // Appendix E step 8; one list in Blink's
        // `paint_layer_paint_order_iterator.h`). An absolute box at its static
        // position lives in the top layer (`late_push`), which was released
        // only at the end of the container, OVER the positioned siblings later
        // in the tree (`position-sticky-stacking-context-002`:
        // `#overlapped-red` covered the sticky and the `relative` one). The
        // layer is released before such a sibling: its empty stand-ins of zero
        // height do not touch the layout, and the probes of the boxes in it
        // stand earlier in the list, so their holes are known by then. A
        // negative `z-index` paints before the flow: the layer is no concern.
        if let Node::Element(e) = n
            && opts.cx.position.state.late_pending()
            && e.style
                .used()
                .reset_positioned
                .z_index
                .is_none_or(|z| z >= 0)
            && matches!(
                e.style.used().reset_positioned.position,
                Some(crate::style::computed::Position::Relative)
                    | Some(crate::style::computed::Position::Sticky)
            )
        {
            out.extend(late_layer.finish());
            late_layer =
                crate::layout::positioned::layer_scope::LayerScope::late(&opts.cx.position.state);
        }
        if let Node::Element(e) = n {
            // Отложенный offset-трансформ абсолюта в начальном содержащем
            // блоке: размер окна известен только здесь (`motion::apply_icb`);
            // обёртку `transformed()` ниже строят от `e.style`.
            let patched;
            let e = if e.style.used().reset_transforms.offset_icb {
                let mut copy = e.clone();
                if copy.style.used().has_viewport_lengths(vcx) {
                    copy.style.used_mut().resolve_viewport(opts.viewport, vcx);
                }
                crate::animation::motion::apply_icb(copy.style.used_mut(), opts.viewport, vcx);
                patched = copy;
                &patched
            } else {
                e
            };
            let edge = std::mem::take(&mut first_element) || Some(idx) == last_element;
            if let Some(flow) = &reuse
                && let Some(el) = flow.placeholder(e, edge, opts)
            {
                out.push(el);
                continue;
            }
            if let Some(flow) = &reuse
                && let Some(el) = flow.replay(e, opts)
            {
                out.push(el);
                flow.built(n);
                continue;
            }
            let distant = opts.cx.contracts.reuse.as_ref().and_then(|r| {
                r.scroll
                    .block(e, opts, out.len(), edge || under_tf || ordered_context)
            });
            if let Some(el) = distant.as_ref().and_then(|block| block.replay(opts)) {
                out.push(el);
                if let Some(flow) = &reuse {
                    flow.built(n);
                }
                continue;
            }
            let mark = reuse.as_ref().map(|flow| flow.mark(e, opts, out.len()));
            let tracked = reuse
                .as_ref()
                .zip(mark.as_ref())
                .and_then(|(flow, mark)| flow.child_opts(mark, opts));
            paint_element(
                stk,
                e,
                nodes,
                idx,
                inherited,
                tracked.as_deref().unwrap_or(opts),
                ordered_context,
                under_tf,
                &frame,
                &mut out,
            )
            .await;
            if let Some(block) = distant {
                block.record(opts, &mut out);
            }
            if let (Some(flow), Some(mark)) = (&reuse, mark) {
                flow.give_back(&mark, opts);
                flow.record(e, edge, mark, opts, &mut out);
                flow.built(n);
            }
        }
    }
    if start < nodes.len() {
        let t = trim::para_flags(trim_own, first_para, true);
        out.push(paint_inline_step7(
            letter_scope.paragraph(
                &nodes[start..],
                inherited,
                &opts.inner_value(|cx| cx.inline.trim_para = Some((owner, t))),
            ),
            &nodes[start..],
            opts,
        ));
    }
    if (inherited.reset_text_box.text_box_trim_start || inherited.reset_text_box.text_box_trim_end)
        && !out.is_empty()
        && !ordered_context
    {
        trim::apply(&mut out, nodes, inherited, opts);
    }
    // Верхний слой: то, что обязано рисоваться поверх соседей, идёт последним
    // и возвращается на своё место замеренным сдвигом.
    out.extend(late_layer.finish());
    out
}
