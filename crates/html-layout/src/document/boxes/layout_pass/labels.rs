//! Journal labels follow the input box tree, independently of successful producers.

use super::BoxTree;
use crate::dom::{BoxId, Node};
use std::collections::HashMap;

impl BoxTree {
    pub(crate) fn layout_box_labels(&self, nodes: &[Node]) -> HashMap<BoxId, String> {
        let mut labels = HashMap::new();
        let mut first = self.first;
        if let Some(root) = self.get(first)
            && root.origin == super::super::source::Source::Root
        {
            labels.insert(first, "document root".into());
            first = root.first;
        }
        let mut pending = vec![(nodes, first)];
        while let Some((nodes, mut id)) = pending.pop() {
            for node in nodes {
                let Node::Element(element) = node else {
                    continue;
                };
                let Some(record) = self.get(id) else { continue };
                let synthetic = matches!(record.origin, super::super::source::Source::Synthetic(_));
                labels.insert(
                    id,
                    format!(
                        "{} display={:?} synthetic={synthetic}",
                        element.tag,
                        element.style.used().reset_box_layout.display
                    ),
                );
                id = record.next;
                pending.push((&element.children, record.first));
            }
        }
        labels
    }
}
