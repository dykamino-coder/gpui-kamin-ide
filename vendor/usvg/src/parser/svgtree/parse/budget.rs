//! Source and node limits of one parse session, external resources included.
use super::*;

/// The nodes left for the typed tree after the source and its XML arena.
pub(super) fn after_source(xml: &roxmltree::Document) -> Result<usize, Error> {
    if xml.input_text().len() > super::super::SOURCE_BYTE_LIMIT {
        return Err(Error::NodesLimitReached);
    }
    super::super::NODE_LIMIT
        .checked_sub(xml.descendants().count())
        .ok_or(Error::NodesLimitReached)
}

impl Document<'_> {
    /// Every fallible insertion of the parser asks first.
    pub(crate) fn check_node_budget(&self) -> Result<(), Error> {
        if self.nodes.len() >= self.node_limit {
            Err(Error::NodesLimitReached)
        } else {
            Ok(())
        }
    }
}
