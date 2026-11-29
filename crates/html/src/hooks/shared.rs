//! Temporary element ownership without a RefCell borrow across suspension.

use gpui::AnyElement;
use std::cell::RefCell;

pub(crate) struct SharedElement<'a> {
    slot: &'a RefCell<Option<AnyElement>>,
    value: Option<AnyElement>,
}

impl<'a> SharedElement<'a> {
    pub(crate) fn take(slot: &'a RefCell<Option<AnyElement>>) -> Self {
        let value = slot
            .take()
            .expect("shared element is already being visited");
        Self {
            slot,
            value: Some(value),
        }
    }

    pub(crate) fn element(&mut self) -> &mut AnyElement {
        self.value.as_mut().unwrap()
    }
}

impl Drop for SharedElement<'_> {
    fn drop(&mut self) {
        self.slot.replace(self.value.take());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::IntoElement;

    #[test]
    fn suspended_element_releases_its_cell_and_returns_on_completion_or_unwind() {
        for abort in [false, true] {
            let slot = RefCell::new(Some(gpui::div().into_any_element()));
            let identity = slot
                .borrow_mut()
                .as_mut()
                .unwrap()
                .downcast_mut::<gpui::Div>()
                .unwrap() as *mut gpui::Div;
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let mut held = SharedElement::take(&slot);
                assert!(slot.try_borrow_mut().unwrap().is_none());
                assert_eq!(
                    held.element().downcast_mut::<gpui::Div>().unwrap() as *mut gpui::Div,
                    identity
                );
                if abort {
                    panic!("cancelled prepaint");
                }
            }));
            assert_eq!(result.is_err(), abort);
            let mut restored = slot.borrow_mut();
            assert_eq!(
                restored
                    .as_mut()
                    .unwrap()
                    .downcast_mut::<gpui::Div>()
                    .unwrap() as *mut gpui::Div,
                identity
            );
        }
    }
}
