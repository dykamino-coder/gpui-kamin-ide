//! Итеративная материализация: родитель и курсор детей хранятся в куче.

use super::{Inputs, Materialized};
use crate::dom::Node;
use crate::style::computed::Computed;
use crate::values::ValueCx;
use std::rc::Rc;

/// Проход `materialize`. Родитель-элемент — не обязательно узел над элементом в дереве
/// коробок: анонимная обёртка (`Marks::anonymous_wrapper`) пропускает родителя насквозь,
/// перенесённая коробка (`Marks::style_parent`) берёт стиль исходного родителя, который
/// проход уже встретил раньше по порядку документа (`lent`).
pub(super) fn walk(
    nodes: &[Node],
    parent: &Rc<Computed>,
    generation: Inputs,
    lent: &mut Vec<(u64, Rc<Computed>)>,
    vcx: ValueCx<'_>,
    watch: Option<&Rc<std::cell::Cell<bool>>>,
) -> (bool, bool) {
    let mut changed = false;
    let mut viewport = false;
    let mut sharing = super::sharing::Sharing::default();
    let mut pending = vec![(
        nodes.iter(),
        parent.clone(),
        None::<&crate::dom::Children>,
        false,
    )];
    while let Some((nodes, inherited, _, dirty)) = pending.last_mut() {
        let Some(node) = nodes.next() else {
            let (_, _, owner, dirty) = pending.pop().unwrap();
            if dirty {
                if let Some(owner) = owner {
                    owner.dirty_intrinsic_sizes();
                }
                if let Some((_, _, _, parent_dirty)) = pending.last_mut() {
                    *parent_dirty = true;
                }
            }
            continue;
        };
        crate::work::add!(TreeNodesVisited, 1);
        let Node::Element(e) = node else { continue };
        let moved = e.marks.style_parent;
        // Вне прохода по документу (`rematerialize`) родитель дан уже исходный.
        let source = moved.and_then(|id| lent.iter().rev().find(|(k, _)| *k == id));
        let parent = source
            .map(|(_, c)| c.clone())
            .unwrap_or_else(|| inherited.clone());
        let slot = e.style.slot();
        let (computed, reads) = match slot.get(e.style.cascaded(), &parent, generation) {
            Some(kept) => (kept, slot.reads_viewport()),
            None => sharing.compute(slot, &parent, e.style.cascaded(), vcx),
        };
        viewport |= reads;
        // Равные входы позволяют разделить значение, но ссылка наследования
        // должна указывать на текущего родителя, включая новый кадр каскада.
        let republished = !e
            .style
            .published()
            .is_some_and(|old| old.ptr_eq(&computed.handle));
        changed |= republished;
        *dirty |= republished;
        if republished
            || !slot
                .0
                .borrow()
                .as_ref()
                .is_some_and(|m| Rc::ptr_eq(&m.parent, &parent))
        {
            slot.1.unwatch();
            *slot.0.borrow_mut() = Some(Rc::new(Materialized {
                parent: parent.clone(),
                generation: super::stored(generation, reads),
                computed: computed.clone(),
            }));
        }
        if let Some(watch) = watch {
            slot.1.watch(watch);
        }
        if e.marks.lends_style {
            lent.push((e.node_id, computed.legacy.clone()));
        }
        let inside = if e.marks.anonymous_wrapper {
            parent
        } else {
            computed.legacy
        };
        pending.push((e.children.iter(), inside, Some(&e.children), republished));
    }
    (changed, viewport)
}
