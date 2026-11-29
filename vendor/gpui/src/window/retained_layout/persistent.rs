//! KaminIDE patch: one owner releases all layouts of a retained element tree.

use super::{RetainedLayout, TaffyLayoutEngine, Window};
use std::{cell::RefCell, rc::{Rc, Weak}};

type Engine = RefCell<Option<TaffyLayoutEngine>>;
type Engines = Rc<RefCell<Vec<Weak<Engine>>>>;

thread_local! {
    static OWNER: RefCell<Option<Engines>> = const { RefCell::new(None) };
}

pub(super) fn register(engine: &Rc<Engine>) -> bool {
    OWNER.with(|owner| {
        let owner = owner.borrow();
        let Some(engines) = owner.as_ref() else { return false };
        engines.borrow_mut().push(Rc::downgrade(engine));
        true
    })
}

/// Layout and allocation lifetime of a tree prepared across several frames.
/// The host invalidates this owner when layout inputs change. Scroll offsets
/// alone do not invalidate it. Dropping the owner also breaks cycles from a
/// measure callback through document state back to a nested layout.
pub struct RetainedLayoutTree {
    root: RetainedLayout,
    engines: Engines,
}

impl Default for RetainedLayoutTree {
    fn default() -> Self {
        let engine = Rc::new(RefCell::new(Some(TaffyLayoutEngine::new())));
        Self {
            root: RetainedLayout(engine.clone()),
            engines: Rc::new(RefCell::new(vec![Rc::downgrade(&engine)])),
        }
    }
}

impl RetainedLayoutTree {
    /// Start the next layout pass of this embedding. Captured subtrees keep
    /// their identities and may be claimed by the new document generation.
    pub fn begin_layout(&self, window: &mut Window) {
        self.enter(window, |window| {
            window.layout_engine.as_mut().expect("retained layout engine").clear();
        });
    }

    /// Construct, measure or prepare descendants under their original layout.
    /// Nested independent layouts and lazy elements inherit this tree's lifetime.
    pub fn enter<R>(&self, window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> R {
        struct Restore(Option<Engines>);
        impl Drop for Restore {
            fn drop(&mut self) { OWNER.with(|owner| *owner.borrow_mut() = self.0.take()); }
        }
        let _restore = Restore(OWNER.with(|owner| owner.replace(Some(self.engines.clone()))));
        crate::with_owned_elements(|| window.with_retained_layout(&mut self.root.clone(), f))
    }
}

impl Drop for RetainedLayoutTree {
    fn drop(&mut self) {
        // Take the registry before dropping callbacks: destructors may release
        // other owners, and no registry borrow may span arbitrary destructors.
        let engines = self.engines.take();
        for engine in engines {
            if let Some(engine) = engine.upgrade() {
                let taken = engine.borrow_mut().take();
                drop(taken);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_owner_outlives_a_frame_and_releases_cloned_layout_handles() {
        let tree = RetainedLayoutTree::default();
        let root = tree.root.clone();
        super::super::release_frame_layouts();
        assert!(root.0.borrow().is_some());
        drop(tree);
        assert!(root.0.borrow().is_none());
    }

    #[test]
    fn nested_layouts_are_released_with_their_owner() {
        let tree = RetainedLayoutTree::default();
        OWNER.with(|owner| *owner.borrow_mut() = Some(tree.engines.clone()));
        let nested = RetainedLayout::default();
        OWNER.with(|owner| owner.borrow_mut().take());
        super::super::release_frame_layouts();
        assert!(nested.0.borrow().is_some());
        drop(tree);
        assert!(nested.0.borrow().is_none());
    }
}
