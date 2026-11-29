//! Дети листов из групп корневых узлов: копии ICB/fixed, имена страниц, формы.

use super::PAGE_COPIES;
use crate::dom::Node;
use crate::layout::fragment::ShapeCx;
use crate::layout::fragment::table_bands::repeat_candidates;
use crate::layout::options::RenderOpts;
use crate::style::computed::{BoxStyle, Display};
use gpui::AnyElement;
mod breaks;
mod flex;
mod frame;
mod inline;
mod laid;
mod leaf;
mod oof;
mod paint;
mod shape;
use shape::group_margins;
mod names;
use names::group_break_names;
#[allow(clippy::too_many_arguments)]
pub(super) fn page_kids_from_groups(
    opts: &RenderOpts,
    root: &BoxStyle,
    percentages: &crate::layout::fragment::flow::PagePercentages,
    left: f32,
    right: f32,
    top: f32,
    root_page: String,
    shape_cx: ShapeCx,
    icb_copies: &mut [Vec<AnyElement>],
    fixed_copies: &mut [Vec<AnyElement>],
    kids: &mut Vec<super::super::page_stack::PageKid>,
    mut prev_end: Option<String>,
    mut first: bool,
    aw: f32,
    ah: f32,
    layer: impl Fn(Vec<AnyElement>) -> Vec<AnyElement>,
    floated: impl Fn(&Node) -> bool,
    groups: Vec<Vec<Node>>,
    vertical: Option<bool>,
) {
    let vcx = opts.cx.frame();
    for group in &groups {
        let n = &group[0];
        if let Node::Element(e) = n
            && matches!(e.style.used().reset_box_layout.display, Some(Display::None))
        {
            continue;
        }
        let first_kid = first;
        let pad_top = if first { top } else { 0.0 };
        first = false;
        let (fb, fa, monolith, renamed, start_name) =
            group_break_names(&root_page, &mut prev_end, &floated, group, n, vcx);
        let prepared = match vertical {
            Some(rl) => laid::vertical_group(
                group,
                root,
                ah - top,
                if first_kid {
                    if rl { right } else { left }
                } else {
                    0.0
                },
                rl,
                vcx,
            ),
            None => laid::group(group, root, aw - left - right, pad_top, (fb, fa), vcx),
        };
        let group = prepared
            .as_ref()
            .map_or(group.as_slice(), |p| p.nodes.as_slice());
        let n = &group[0];
        let margins = match (&prepared, vertical) {
            (Some(p), _) => p.margins,
            (_, Some(_)) => (0.0, 0.0, 0.0),
            _ => group_margins(root, group, n, pad_top, vcx),
        };
        let watched = breaks::recorder(
            group,
            n,
            vertical,
            prepared.as_ref().is_some_and(|p| p.blocks),
            shape_cx,
            vcx,
        );
        // Таблица, чьи ряды даёт раскладка копии: может ли повторяться её
        // шапка и подвал (`break-inside: avoid*` секции).
        let measured_table = watched
            .blocks()
            .and_then(|b| b.table.as_ref())
            .map(|t| (t.head.is_some_and(|s| s.2), t.foot.is_some_and(|s| s.2)));
        let leaf = (vertical.is_none() && prepared.is_some() && !monolith)
            .then(|| leaf::paint_leaf(opts, root, group, (left, right, pad_top), ah, percentages))
            .flatten();
        let inline = vertical
            .is_none()
            .then(|| inline::paint_inline(opts, root, group, (left, right, pad_top)))
            .flatten();
        let paint = paint::Paint {
            opts,
            root,
            group,
            watched: &watched,
            padding: (left, right, top),
            height: ah,
            first: first_kid,
            vertical,
            layer: &layer,
        };
        let regrow = (leaf.is_none() && inline.is_none())
            .then(|| {
                flex::regrow(
                    opts,
                    root,
                    group,
                    &watched,
                    (left, right, top),
                    first_kid,
                    (aw, ah),
                    vertical,
                    icb_copies,
                    fixed_copies,
                )
            })
            .flatten();
        let (el, frags) = match (&leaf, &regrow) {
            _ if inline.is_some() => (
                paint.build(true, false, &mut icb_copies[0], &mut fixed_copies[0]),
                Vec::new(),
            ),
            (Some(_), _) => (
                paint.build(true, false, &mut icb_copies[0], &mut fixed_copies[0]),
                Vec::new(),
            ),
            (_, Some(r)) => r.rebuild(PAGE_COPIES - 1),
            _ => (
                paint.build(true, false, &mut icb_copies[0], &mut fixed_copies[0]),
                (1..PAGE_COPIES)
                    .map(|i| paint.build(false, false, &mut icb_copies[i], &mut fixed_copies[i]))
                    .collect(),
            ),
        };
        // Монолит выше листа решается в `fill` (правило «сначала перенос,
        // потом разрыв внутри»): здесь мера считается и для него — точки
        // класса A нужны, когда он окажется с верха страницы.
        let replay = inline.is_none()
            && crate::layout::multicol::stack_child::replay::page_replayable(group);
        kids.push(crate::layout::page::page_stack::PageKid {
            // Повтор шапки и подвала — только у таблицы, чьи секции записала
            // раскладка копии: полосы решаются по ним (`page_stack::kid`).
            repeat: measured_table
                .filter(|_| vertical.is_none())
                .and_then(|(head, foot)| {
                    let band = || paint.build(false, true, &mut Vec::new(), &mut Vec::new());
                    repeat_candidates(
                        head,
                        foot,
                        || (1..PAGE_COPIES).map(|_| band()).collect(),
                        || (0..PAGE_COPIES).map(|_| band()).collect(),
                    )
                }),
            percentages: (vertical.is_none() && regrow.is_some()).then(|| percentages.clone()),
            regrow,
            oof: paint.oof_source(),
            leaf,
            inline,
            watched: Some(watched),
            float_id: match n {
                Node::Element(e) if floated(n) => Some(e.node_id),
                _ => None,
            },
            float_extent: prepared.as_ref().is_some_and(|p| p.float_extent)
                || group.iter().any(&floated),
            replay,
            // The measured flow of a regrown copy sets it (`measure`).
            reach: None,
            end: Default::default(),
            el,
            frags,
            monolith,
            force_before: fb || renamed,
            renamed,
            force_after: fa,
            page: start_name,
            mt: margins.0,
            mb: margins.1,
            inner_top: margins.2,
        });
    }
}
