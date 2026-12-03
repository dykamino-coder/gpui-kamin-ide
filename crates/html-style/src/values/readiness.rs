//! Наблюдение за работой кадра: отложенный layout и вложенные документы.
//! Флаг читается хостом только после завершения GPU-кадра. Шрифты загружаются
//! синхронно при разборе; ImageStore учитывает загрузку и декодирование картинок.

use super::DocumentValues;
use std::cell::{Cell, RefCell};
use std::rc::Rc;

#[derive(Default)]
pub(super) struct FrameState {
    deferred: Cell<bool>,
    children: RefCell<Vec<Rc<DocumentValues>>>,
}

impl FrameState {
    pub(super) fn begin(&self) {
        self.deferred.set(false);
        self.children.borrow_mut().clear();
    }
}

impl DocumentValues {
    /// Существующий проход потребовал следующую раскладку. Только наблюдение:
    /// вызов не планирует кадры и не меняет результат layout/paint.
    pub fn defer_frame(&self) {
        self.readiness.deferred.set(true);
    }

    /// Вложенный документ должен закончить работу вместе с внешним.
    pub fn observe_child(&self, child: Rc<DocumentValues>) {
        self.resources.depend_on(&child.resources);
        self.readiness.children.borrow_mut().push(child);
    }

    /// Constant-time freshness check; dependency propagation happens on resource writes.
    pub fn resource_revision(&self) -> u64 {
        self.resources.epoch()
    }

    #[cfg(feature = "heap-report")]
    pub fn resource_revision_heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        ops.at("resources/dependency-epochs", |ops| {
            self.resources.heap(ops) + self.images.borrow().changes_heap(ops)
        })
    }

    /// Вложенные документы текущего кадра (копия списка, без удержания borrow).
    pub(super) fn observed_children(&self) -> Vec<Rc<DocumentValues>> {
        self.readiness.children.borrow().clone()
    }

    /// Вложенные failures возникают и при отложенной сборке дочернего кадра.
    pub fn embedded_failure(&self) -> Option<crate::dom::outcome::DocumentFailure> {
        self.embedded_failure.get().or_else(|| {
            self.readiness
                .children
                .borrow()
                .iter()
                .find_map(|child| child.embedded_failure())
        })
    }

    pub fn child_traversal_limit(&self) -> Option<crate::dom::outcome::TraversalLimit> {
        self.readiness.children.borrow().iter().find_map(|child| {
            child
                .traversal_limit()
                .or_else(|| child.child_traversal_limit())
        })
    }

    /// Ресурсы готового кадра не сменили ревизию: ни одна картинка этого и
    /// вложенных документов не ждёт загрузки и не перезапрошена. Изменённая
    /// ревизия ставит картинку в очередь, как в начале кадра.
    pub fn resources_unchanged(&self) -> bool {
        self.revalidate_images() == 0
            && !self.images.borrow().has_pending()
            && self
                .readiness
                .children
                .borrow()
                .iter()
                .all(|child| child.resources_unchanged())
    }

    pub fn frame_ready(&self) -> bool {
        self.painted.get()
            && !self.readiness.deferred.get()
            && !self.images.borrow().has_pending()
            && self
                .readiness
                .children
                .borrow()
                .iter()
                .all(|child| child.frame_ready())
    }

    /// Layout/prepaint reached a fixed point, independently of painting.
    pub fn layout_ready(&self) -> bool {
        !self.readiness.deferred.get()
            && !self.images.borrow().has_pending()
            && self
                .readiness
                .children
                .borrow()
                .iter()
                .all(|child| child.layout_ready())
    }
}

#[cfg(any(test, feature = "engine-test-support"))]
pub mod inventory_cases {
    use crate::values::DocumentValues;

    pub fn nested_terminal_failure_is_visible_to_the_root_document() {
        let root = DocumentValues::detached(Default::default());
        let child = DocumentValues::detached(Default::default());
        let grandchild = DocumentValues::detached(Default::default());
        let mut failure = crate::dom::outcome::DocumentFailure::new(
            crate::dom::outcome::FailureReason::XmlSyntax { row: 1, column: 2 },
        );
        failure.scope = crate::dom::outcome::FailureScope::EmbeddedDocument;
        grandchild.embedded_failure.set(Some(failure));
        child.observe_child(grandchild);
        root.observe_child(child);
        assert_eq!(root.embedded_failure(), Some(failure));
    }

    pub fn nested_traversal_limit_reaches_the_root_without_rejecting_it() {
        let root = DocumentValues::detached(Default::default());
        let child = DocumentValues::detached(Default::default());
        let grandchild = DocumentValues::detached(Default::default());
        grandchild.traversal.set_embedded();
        grandchild
            .traversal
            .limit(crate::dom::outcome::TraversalKind::BoxBuild, 64, 65);
        let expected = grandchild.traversal_limit();
        child.observe_child(grandchild);
        root.observe_child(child);
        assert_eq!(root.child_traversal_limit(), expected);
        assert!(root.embedded_failure().is_none());
    }

    pub fn paint_and_all_nested_work_must_finish() {
        let doc = DocumentValues::detached(Default::default());
        let child = DocumentValues::detached(Default::default());
        assert!(!doc.frame_ready());
        doc.painted.set(true);
        assert!(doc.frame_ready());
        doc.observe_child(child.clone());
        assert!(!doc.frame_ready());
        child.painted.set(true);
        assert!(doc.frame_ready());
        child.defer_frame();
        assert!(!doc.frame_ready());
        doc.begin_frame_inputs();
        doc.reset_painted_frame();
        assert!(!doc.frame_ready());
        doc.painted.set(true);
        assert!(doc.frame_ready());
    }
}
