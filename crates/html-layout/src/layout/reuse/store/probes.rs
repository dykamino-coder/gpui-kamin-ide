//! Readers of a document's kept block records that only the facade tests use.

use super::Store;
use crate::dom::Element;

impl Store {
    /// The last flow key holds `html`/`body` boxes, for tests.
    #[test_pub]
    pub(crate) fn key_holds_boxes(&self) -> Option<bool> {
        let last = self.last.borrow();
        last.as_ref().map(|key| key.body.is_some())
    }

    /// Build inputs of the kept records, for tests.
    #[test_pub]
    pub(crate) fn recorded(&self) -> Vec<Element> {
        let records = self.records.borrow();
        let sources = records.values().filter_map(|r| r.source.element());
        sources.collect()
    }
}
