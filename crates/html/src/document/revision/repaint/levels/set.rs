//! The result of a restyle probe (`Levels`): the elements it restyles by
//! their damage, the elements whose boxes change, and its style work.

use super::super::Restyle;
use markup5ever_rcdom::Handle;
use std::collections::HashMap;

/// An element whose boxes change (or the document), with the value that decides it.
#[derive(Clone)]
pub(in crate::document::revision::repaint) struct Deeper {
    /// The source element; the document node for a document-wide damage.
    pub(in crate::document::revision::repaint) handle: Handle,
    pub(in crate::document::revision::repaint) why: &'static str,
}

/// The elements a batch restyles, by their damage: the restyles a box takes
/// in place (paint or layout values) by box number, and the elements whose
/// boxes change.
#[derive(Default)]
pub(in crate::document::revision::repaint) struct Levels {
    pub(in crate::document::revision::repaint) restyles: HashMap<u64, Restyle>,
    pub(in crate::document::revision::repaint) deeper: Vec<Deeper>,
    /// Elements whose style the probe computed again (`RESTYLED_ELEMENTS`).
    pub(in crate::document::revision::repaint) restyled: u64,
}

impl Levels {
    pub(super) fn deeper(&mut self, handle: &Handle, why: &'static str) {
        let handle = handle.clone();
        self.deeper.push(Deeper { handle, why });
    }

    /// The whole document restyles: its rules or its cascades did not resolve.
    pub(in crate::document::revision::repaint) fn document(
        document: &Handle,
        why: &'static str,
    ) -> Self {
        let mut levels = Self::default();
        levels.deeper(document, why);
        levels
    }
}
