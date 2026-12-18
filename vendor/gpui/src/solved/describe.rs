//! KaminIDE patch: a served stub described for a miss report
//! (`crate::take_solved_misses`): why a frame was not served.

use super::Session;

impl Session {
    /// A stub's name and pass, the passes recorded for that name and its
    /// parent's name.
    pub(crate) fn describe(&self, index: u32) -> String {
        let (identity, pass) = self.key(index);
        let record = self.mode.layout().0.borrow();
        let mut passes: Vec<u16> = (record.nodes.keys())
            .filter(|(i, _)| *i == identity)
            .map(|(_, p)| *p)
            .collect();
        passes.sort_unstable();
        let parent = self.parent(index).map(|p| self.identity(p));
        let fragment = record.names.as_ref().and_then(|names| names.borrow().identity(identity));
        format!("{identity:#x} {fragment:?} pass {pass} (recorded {passes:?}, parent {parent:x?})")
    }
}
