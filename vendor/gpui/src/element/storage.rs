//! KaminIDE patch: explicit ownership for laid-out elements awaiting paint.

use super::{ArenaBox, Drawable, Element, ElementObject, with_element_arena};
use std::{cell::Cell, ops::{Deref, DerefMut}};

thread_local! {
    static OWNED: Cell<bool> = const { Cell::new(false) };
}

/// Construct elements whose storage is owned by their tree rather than the
/// frame arena. The caller must separately retain the layout owning their IDs.
/// This scope includes elements constructed lazily by request/layout callbacks.
pub fn with_owned_elements<R>(f: impl FnOnce() -> R) -> R {
    struct Restore(bool);
    impl Drop for Restore {
        fn drop(&mut self) { OWNED.set(self.0); }
    }
    let _restore = Restore(OWNED.replace(true));
    f()
}

pub(super) enum Storage {
    Frame(ArenaBox<dyn ElementObject>),
    Owned(Box<dyn ElementObject>),
}

impl Storage {
    pub(super) fn new<E: Element>(element: E) -> Self {
        if OWNED.get() {
            Self::Owned(Box::new(Drawable::new(element)))
        } else {
            Self::Frame(with_element_arena(|arena| arena.alloc(|| Drawable::new(element)))
                .map(|element| element as &mut dyn ElementObject))
        }
    }
}

impl Deref for Storage {
    type Target = dyn ElementObject;
    fn deref(&self) -> &Self::Target {
        match self { Self::Frame(value) => &**value, Self::Owned(value) => value.as_ref() }
    }
}

impl DerefMut for Storage {
    fn deref_mut(&mut self) -> &mut Self::Target {
        match self { Self::Frame(value) => &mut **value, Self::Owned(value) => value.as_mut() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AnyElement, App, Bounds, GlobalElementId, InspectorElementId,
        IntoElement, LayoutId, Pixels, Window};
    use std::rc::Rc;

    struct Tracked(Rc<Cell<usize>>);
    impl Drop for Tracked { fn drop(&mut self) { self.0.set(self.0.get() + 1); } }
    impl IntoElement for Tracked {
        type Element = Self;
        fn into_element(self) -> Self { self }
    }
    impl Element for Tracked {
        type RequestLayoutState = ();
        type PrepaintState = ();
        fn id(&self) -> Option<crate::ElementId> { None }
        fn source_location(&self) -> Option<&'static std::panic::Location<'static>> { None }
        fn request_layout(&mut self, _: Option<&GlobalElementId>,
            _: Option<&InspectorElementId>, _: &mut Window, _: &mut App) -> (LayoutId, ()) {
            unreachable!("storage must not request layout")
        }
        fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>,
            _: Bounds<Pixels>, _: &mut (), _: &mut Window, _: &mut App) {}
        fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>,
            _: Bounds<Pixels>, _: &mut (), _: &mut (), _: &mut Window, _: &mut App) {}
    }

    #[test]
    fn an_owned_tree_survives_its_construction_scope_and_drops_once() {
        let drops = Rc::new(Cell::new(0));
        let mut tree = with_owned_elements(|| AnyElement::new(Tracked(drops.clone())));
        assert!(!OWNED.get());
        assert_eq!(drops.get(), 0);
        assert!(tree.downcast_mut::<Tracked>().is_some());
        drop(tree);
        assert_eq!(drops.get(), 1);
    }

    #[test]
    fn nested_and_unwound_scopes_restore_the_allocation_mode() {
        with_owned_elements(|| {
            with_owned_elements(|| assert!(OWNED.get()));
            assert!(OWNED.get());
            let result = std::panic::catch_unwind(|| with_owned_elements(|| panic!("trial")));
            assert!(result.is_err());
            assert!(OWNED.get());
        });
        assert!(!OWNED.get());
    }
}
