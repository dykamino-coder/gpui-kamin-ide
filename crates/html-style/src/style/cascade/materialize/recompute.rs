//! Каскад: вычисление элемента заново под его родителем-элементом — после правки каскадного
//! стиля кадром анимации и с объявлениями источника position-try.

use crate::dom::{Node, SharedStyle};
use crate::style::computed::{BoxStyle, Computed, ElementStyle};
use crate::values::ValueCx;
use std::rc::Rc;

/// Материализовать заново элемент `e`, чей каскадный стиль правлен после материализации
/// (кадр анимации — источник каскада), и его поддерево под тем же родителем-элементом, что и
/// у исходного `original`: потомки с каскадным `inherit` видят новые значения.
pub fn rematerialize(
    original: &SharedStyle,
    e: crate::dom::Element,
    vcx: ValueCx<'_>,
) -> crate::dom::Element {
    let Some((_, parent)) = original.slot().with_parent() else {
        return e;
    };
    let nodes = [Node::Element(e)];
    super::materialize(&nodes, &parent, vcx);
    let [Node::Element(e)] = nodes else {
        unreachable!("one element in, one element out")
    };
    e
}

/// Compute the style `new`, whose cascaded stage was rewritten in place, before any walk
/// of the document: a repaint reads it at once. Its parent is that of the copy `old` it
/// was rewritten from; `replaced` gives the parent's new style if it was rewritten too.
/// A style no walk has computed yet stays as it is.
pub fn recompute_rewritten(
    old: &SharedStyle,
    new: &SharedStyle,
    replaced: impl FnOnce(&Rc<Computed>) -> Option<Rc<Computed>>,
    vcx: ValueCx<'_>,
) {
    let Some((_, parent)) = old.slot().with_parent() else {
        return;
    };
    let parent = replaced(&parent).unwrap_or(parent);
    let vcx = vcx.persistent();
    let slot = new.slot();
    let (computed, reads) = crate::values::viewport_reads::track(vcx.doc, || {
        slot.compute(&parent, new.cascaded(), vcx)
    });
    *slot.0.borrow_mut() = Some(Rc::new(super::Materialized {
        parent,
        generation: super::stored(super::inputs(vcx), reads),
        computed,
        unwalked: true,
    }));
}

/// Вычислить элемент заново с дополнительными объявлениями `edit` (источник каскада
/// position-try, css-anchor-position-1 §fallback-rule) под его родителем-элементом и
/// положить изменившиеся поля на стиль коробки `c`: значения проходят ту же стадию
/// вычисления (zoom, шрифтовые единицы, `inherit`), что и остальные. `false` — у стиля
/// нет материализации (стиль одной стадии), объявления не применены.
pub fn recompute_onto(
    c: &mut BoxStyle,
    own: &SharedStyle,
    edit: impl FnOnce(&mut Computed),
    vcx: ValueCx<'_>,
) -> bool {
    let Some((materialized, parent)) = own.slot().with_parent() else {
        return false;
    };
    let mut declared = own.cascaded().clone();
    edit(&mut declared);
    let context = c.element_style.as_ref().and_then(|p| p.parent.clone());
    let parent = context
        .as_ref()
        .and_then(|p| p.variant_for(&parent))
        .unwrap_or(&parent);
    let computed = own.slot().compute(parent, &declared, vcx).legacy;
    let previous = c
        .element_style
        .as_ref()
        .map(|p| p.computed.clone())
        .unwrap_or_else(|| materialized.clone());
    super::used::lay_used(c, &computed, &previous);
    c.element_style = Some(ElementStyle {
        original: materialized,
        computed,
        parent: context,
    });
    true
}

#[cfg(test)]
mod tests {
    use super::super::materialize_changed;
    use crate::dom::Node;
    use std::rc::Rc;

    #[test]
    fn a_style_computed_for_a_repaint_is_still_new_to_the_next_walk() {
        let mut parsed = crate::dom::parse("<body><p>a</p></body>", "");
        let root = Rc::new(Default::default());
        assert!(materialize_changed(&parsed.nodes, &root, parsed.values()));
        assert!(!materialize_changed(&parsed.nodes, &root, parsed.values()));
        let first = parsed.nodes.iter_mut().find_map(|node| match node {
            Node::Element(e) => Some(e),
            _ => None,
        });
        let e = first.expect("an element");
        let before = e.style.clone();
        e.style.set_cascaded_paint(before.cascaded());
        assert!(e.style.published().is_none());
        let after = e.style.clone();
        super::recompute_rewritten(&before, &after, |_| None, parsed.values());
        assert!(after.published().is_some());
        if let Some(Node::Element(e)) = parsed
            .nodes
            .iter_mut()
            .find(|n| matches!(n, Node::Element(_)))
        {
            e.style = after;
        }
        assert!(materialize_changed(&parsed.nodes, &root, parsed.values()));
        assert!(!materialize_changed(&parsed.nodes, &root, parsed.values()));
    }
}
