//! Сбор и гашение `::scroll-marker` потомков скроллера (css-overflow-5).
//!
//! `collect_scroll_markers` вынимает маркеры в порядке документа (сначала
//! маркер хозяина, затем маркеры потомков), не заходя во вложенные скроллеры,
//! готовые группы и псевдокоробки; хозяин с `position: absolute|fixed`
//! считается, только если его содержащий блок внутри скроллера, иначе его
//! поддерево гасится. `purge_scroll_markers` убирает маркеры поддерева у
//! скроллера без `scroll-marker-group`.

use crate::dom::*;
use crate::style::computed::{Display, Position};

/// Убрать все `::scroll-marker` поддерева (их скроллер без группы), не
/// заходя в уже собранные группы.
///
/// A nested scroll container has already collected or purged the markers of
/// its own subtree; only its own marker, among its children, is still there. The
/// purge stops at it, so every element is visited by one scroller only.
pub(super) fn purge_scroll_markers(
    admission: &crate::budget::admission::Admission,
    nodes: &mut Vec<Node>,
) -> Result<(), crate::budget::admission::Error> {
    nodes.retain(|n| !matches!(n, Node::Element(e) if e.tag == "::scroll-marker"));
    crate::dom::traversal::preorder(admission, nodes, (), |e, _| {
        if e.tag == "::scroll-marker-group" {
            return None;
        }
        e.children
            .retain(|n| !matches!(n, Node::Element(e) if e.tag == "::scroll-marker"));
        (!scroll_container(e)).then_some(())
    })
}

/// A descendant scroll container, which runs its own marker pass.
fn scroll_container(e: &Element) -> bool {
    use crate::style::computed::Overflow;
    let layout = &e.style.cascaded().reset_box_layout;
    let scrolls = |o: Option<Overflow>| matches!(o, Some(Overflow::Scroll | Overflow::Hidden));
    scrolls(layout.overflow_x) || scrolls(layout.overflow_y)
}

/// Вынуть `::scroll-marker` потомков в порядке документа (§scroll-markers:
/// «tree order of their originating element»): сперва свой маркер хозяина
/// (он лежит последним среди его детей), потом маркеры его потомков. Во
/// вложенные скроллеры не заходим — их маркеры уже собраны или погашены
/// ими самими; в готовые группы и псевдокоробки — тоже. Хозяин с
/// `position: absolute|fixed` считается, только если его содержащий блок
/// внутри скроллера (`abs_ok`/`fixed_ok`): иначе его коробка раскладки
/// лежит снаружи (`scroll-marker-005/006`), и его поддерево гасится.
pub(super) fn collect_scroll_markers(
    admission: &crate::budget::admission::Admission,
    nodes: &mut [Node],
    abs_ok: bool,
    fixed_ok: bool,
    out: &mut Vec<Element>,
) -> Result<(), crate::budget::admission::Error> {
    crate::dom::traversal::preorder_try(
        admission,
        nodes,
        (abs_ok, fixed_ok),
        |e, &(abs_ok, fixed_ok)| {
            if e.tag.starts_with("::") {
                return Ok(None);
            }
            let inside = match e.style.cascaded().reset_positioned.position {
                Some(Position::Absolute) => abs_ok,
                Some(Position::Fixed) => fixed_ok,
                _ => true,
            };
            let mut kept = Vec::with_capacity(e.children.len());
            for c in e.children.drain(..) {
                match c {
                    Node::Element(m) if m.tag == "::scroll-marker" => {
                        if inside {
                            out.push(m);
                        }
                    }
                    other => kept.push(other),
                }
            }
            e.children = kept.into();
            if !inside {
                purge_scroll_markers(admission, &mut e.children)?;
                return Ok(None);
            }
            if scroll_container(e)
                || e.style.cascaded().reset_box_layout.display == Some(Display::None)
            {
                return Ok(None);
            }
            let abs2 = abs_ok
                || crate::style::computed::box_predicates::establishes_cb(e.style.cascaded());
            let fixed2 = fixed_ok
                || e.style.cascaded().reset_transforms.transform.is_some()
                || e.style.cascaded().reset_context.contain_layout == Some(true)
                || e.style.cascaded().reset_context.contain_paint == Some(true);
            Ok(Some((abs2, fixed2)))
        },
    )
}
