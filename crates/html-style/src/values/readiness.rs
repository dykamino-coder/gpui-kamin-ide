//! Наблюдение за работой кадра: отложенный layout и вложенные документы.
//! Флаг читается хостом только после завершения GPU-кадра. Шрифты загружаются
//! синхронно при разборе; ImageStore учитывает загрузку и декодирование картинок.

use super::DocumentValues;
use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

mod embedding;

/// Mutable inputs within one document tree. The tree and host constraints
/// are checked separately by the owner of the retained result.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LayoutGeneration {
    pub fonts: u64,
    pub images: u64,
    pub embedded: u64,
    insets: [u32; 2],
    dark: bool,
    print: bool,
    quirks: bool,
}

#[derive(Default)]
pub(super) struct FrameState {
    deferred: Cell<bool>,
    children: RefCell<Vec<Rc<DocumentValues>>>,
    watch: RefCell<Option<embedding::Watch>>,
    embedded: Arc<AtomicU64>,
    observer: RefCell<Weak<DocumentValues>>,
}

impl FrameState {
    pub(super) fn begin(&self) {
        self.notify_root();
        self.watch.take();
        self.deferred.set(false);
        self.children.borrow_mut().clear();
    }

    pub(super) fn notify_root(&self) {
        if let Some(root) = self.observer.borrow().upgrade() {
            root.readiness.embedded.fetch_add(1, Ordering::Relaxed);
        }
    }
}

impl DocumentValues {
    pub fn layout_generation(&self) -> LayoutGeneration {
        let media = self.media.get();
        LayoutGeneration {
            fonts: self.font_generation(),
            images: self.images.borrow().snapshot().revision(),
            embedded: self.readiness.embedded.load(Ordering::Relaxed),
            insets: self.viewport.unit_insets().map(f32::to_bits),
            dark: media.dark,
            print: media.print,
            quirks: self.quirks.get(),
        }
    }

    /// Существующий проход потребовал следующую раскладку. Только наблюдение:
    /// вызов не планирует кадры и не меняет результат layout/paint.
    pub fn defer_frame(&self) {
        self.readiness.deferred.set(true);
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
        if !self.local_resources_unchanged() {
            return false;
        }
        if let Some(watch) = self.readiness.watch.borrow().as_ref() {
            return watch
                .poll
                .iter()
                .all(|child| child.local_resources_unchanged());
        }
        self.readiness
            .children
            .borrow()
            .iter()
            .all(|child| child.resources_unchanged())
    }

    fn local_resources_unchanged(&self) -> bool {
        self.revalidate_images() == 0 && !self.images.borrow().has_pending()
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
}

#[cfg(test)]
mod tests;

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
