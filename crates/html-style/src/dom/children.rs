//! Общие дети элемента: копия коробки не копирует поддерево и не углубляет drop.

use super::Node;
use std::ops::{Deref, DerefMut};
use std::rc::Rc;

mod box_summary;
mod positioned_facts;
pub use box_summary::{BoxTextFacts, BoxTreeSummary};
pub use positioned_facts::{PositionedFacts, PositionedQuery};

/// Дети элемента с копированием при изменении списка.
#[derive(Clone, Debug, Default)]
pub struct Children(Rc<Snapshot>);

/// Метка идентичности снимка без владения узлами и intrinsic-результатом.
#[derive(Clone, Debug)]
pub struct ChildrenMark(std::rc::Weak<Snapshot>);

impl ChildrenMark {
    /// Последний владелец снимка ещё не освободил его содержимое.
    pub fn is_alive(&self) -> bool {
        self.0.strong_count() != 0
    }

    /// The marked snapshot is alive and holds exactly the nodes `nodes`: a
    /// live slice is compared with a live snapshot only.
    pub fn holds(&self, nodes: &[Node]) -> bool {
        self.0
            .upgrade()
            .is_some_and(|snapshot| std::ptr::eq(snapshot.nodes.as_slice(), nodes))
    }
}

#[derive(Default)]
struct StyleRevision(std::cell::Cell<u32>);

/// A count of changes is not a value of the list: equal trees print equally.
impl std::fmt::Debug for StyleRevision {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StyleRevision")
    }
}

#[derive(Debug, Default)]
struct Snapshot {
    nodes: Vec<Node>,
    intrinsic: super::intrinsic::IntrinsicCache,
    box_summary: std::cell::Cell<Option<BoxTreeSummary>>,
    positioned: std::cell::Cell<PositionedFacts>,
    /// Changes of computed styles below the list (`style_revision`).
    styles: StyleRevision,
}

impl Clone for Snapshot {
    fn clone(&self) -> Self {
        Self {
            nodes: self.nodes.clone(),
            intrinsic: Default::default(),
            box_summary: Default::default(),
            positioned: Default::default(),
            styles: Default::default(),
        }
    }
}

impl Children {
    /// Слот узла переживает кадры, пока неизменны стиль и входы intrinsic-меры.
    pub fn intrinsic_sizes(&self, input: super::IntrinsicInput) -> super::IntrinsicSizes {
        self.0.intrinsic.sizes(input)
    }

    /// Изменение computed-стиля самого узла или его потомка.
    pub fn dirty_intrinsic_sizes(&self) {
        self.0.intrinsic.dirty();
        self.0.box_summary.set(None);
        self.0.positioned.take();
        self.0.styles.0.set(self.style_revision().wrapping_add(1));
    }

    /// Differs after a change of a computed style anywhere below: a new viewport
    /// width changes styles in place, without a new snapshot.
    pub fn style_revision(&self) -> u32 {
        self.0.styles.0.get()
    }

    /// Ready facts of the list without walking the nodes or a separate tree index.
    pub fn box_summary(&self) -> Option<BoxTreeSummary> {
        self.0.box_summary.get()
    }

    /// Publication of the post-order preparation; the facts live as long as the snapshot.
    pub fn publish_box_summary(&self, summary: BoxTreeSummary) {
        self.0.box_summary.set(Some(summary));
    }

    /// Answer of `query` about the subtrees of the list: computed by `answer`
    /// once per snapshot, forgotten with any change of the list.
    pub fn positioned_fact(
        &self,
        query: PositionedQuery,
        answer: impl FnOnce(&[Node]) -> bool,
    ) -> bool {
        if let Some(known) = self.0.positioned.get().get(query) {
            return known;
        }
        let value = answer(&self.0.nodes);
        self.0
            .positioned
            .set(self.0.positioned.get().with(query, value));
        value
    }

    /// Идентичность неизменяемого снимка: изменение списка отделяет его через COW.
    pub fn identity(&self) -> usize {
        Rc::as_ptr(&self.0) as usize
    }

    /// Метка снимка без владения узлами: пока она жива, адрес `identity` не
    /// достаётся другому списку, а поддерево освобождает последний владелец.
    pub fn mark(&self) -> ChildrenMark {
        ChildrenMark(Rc::downgrade(&self.0))
    }

    pub fn into_vec(mut self) -> Vec<Node> {
        match Rc::try_unwrap(std::mem::take(&mut self.0)) {
            Ok(snapshot) => snapshot.nodes,
            Err(snapshot) => snapshot.nodes.clone(),
        }
    }
}

impl From<Vec<Node>> for Children {
    fn from(mut nodes: Vec<Node>) -> Self {
        // Опубликованный COW-снимок удерживается вместе с intrinsic-кэшем.
        // Запас ёмкости построителя больше не нужен: при следующей правке
        // Vec снова растёт обычным способом, а неизменённые копии делят снимок.
        nodes.shrink_to_fit();
        Self(Rc::new(Snapshot {
            nodes,
            intrinsic: Default::default(),
            box_summary: Default::default(),
            positioned: Default::default(),
            styles: Default::default(),
        }))
    }
}

impl FromIterator<Node> for Children {
    fn from_iter<T: IntoIterator<Item = Node>>(iter: T) -> Self {
        Vec::from_iter(iter).into()
    }
}

impl Deref for Children {
    type Target = Vec<Node>;
    fn deref(&self) -> &Self::Target {
        &self.0.nodes
    }
}

impl DerefMut for Children {
    fn deref_mut(&mut self) -> &mut Self::Target {
        // Правка текста, стиля потомка или списка отделяет только изменяемую
        // ветвь. Копии старого снимка сохраняют свой корректный результат.
        let snapshot = Rc::make_mut(&mut self.0);
        snapshot.intrinsic.dirty();
        snapshot.box_summary.set(None);
        snapshot.positioned.take();
        &mut snapshot.nodes
    }
}

impl IntoIterator for Children {
    type Item = Node;
    type IntoIter = std::vec::IntoIter<Node>;
    fn into_iter(self) -> Self::IntoIter {
        self.into_vec().into_iter()
    }
}

impl<'a> IntoIterator for &'a Children {
    type Item = &'a Node;
    type IntoIter = std::slice::Iter<'a, Node>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl<'a> IntoIterator for &'a mut Children {
    type Item = &'a mut Node;
    type IntoIter = std::slice::IterMut<'a, Node>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter_mut()
    }
}

/// Единственный владелец списка; слабые метки снимков отделяются от узлов
/// без их копирования, чтобы drop оставался итеративным.
fn sole(snapshot: &mut Rc<Snapshot>) -> Option<Vec<Node>> {
    if let Some(snapshot) = Rc::get_mut(snapshot) {
        return Some(std::mem::take(&mut snapshot.nodes));
    }
    (Rc::strong_count(snapshot) == 1)
        .then(|| {
            Rc::try_unwrap(std::mem::take(snapshot))
                .ok()
                .map(|s| s.nodes)
        })
        .flatten()
}

impl Drop for Children {
    fn drop(&mut self) {
        let Some(mut pending) = sole(&mut self.0) else {
            return;
        };
        while let Some(node) = pending.pop() {
            if let Node::Element(mut e) = node {
                if let Some(mut children) = sole(&mut e.children.0) {
                    pending.append(&mut children);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(feature = "heap-report")]
impl kamin_heap::HeapSize for Children {
    fn heap_size(&self, ops: &mut kamin_heap::Ops) -> usize {
        let snapshot = &self.0;
        // Блок снимка и буфер узлов — DOM; кэш intrinsic — layout.
        let block = ops.at("dom/nodes", |ops| ops.shallow(Rc::as_ptr(snapshot)));
        if block == 0 {
            return 0;
        }
        let nodes = &snapshot.nodes;
        let buffer = ops.at("dom/nodes", |ops| {
            ops.buffer(nodes.as_ptr(), nodes.capacity())
        });
        let cache = ops.at("layout/intrinsic", |ops| snapshot.intrinsic.heap_size(ops));
        block + buffer + cache + nodes.as_slice().heap_size(ops)
    }
}
