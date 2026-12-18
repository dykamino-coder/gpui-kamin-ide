//! A sealed pass and references into its single geometry store.

use super::{LayoutFragmentIdentity, SolvedLayout, SolvedMode};
use crate::{Bounds, Pixels, point, px, size};

/// An immutable accepted pass. A frame may serve it, never record into it.
#[derive(Clone, Debug)]
pub struct AcceptedLayout(SolvedLayout);

/// Placement of a fragment, referencing the canonical solved node's size.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SolvedFragment {
    pub(crate) node: u64,
    pub(crate) pass: u16,
    pub(crate) origin: [f32; 2],
    pub(crate) scale: f32,
}

impl SolvedFragment {
    pub fn same_node(self, other: Self) -> bool {
        self.node_key() == other.node_key()
    }
    /// Opaque canonical node reference, usable as a capture-table key.
    pub fn node_key(self) -> (u64, u16) {
        (self.node, self.pass)
    }
}

impl SolvedLayout {
    /// Refuse the entire candidate when a leaf omitted a side output.
    pub fn accept(self) -> Option<AcceptedLayout> {
        let mut record = self.0.borrow_mut();
        if record.flow_output_mismatches != 0 {
            return None;
        }
        if let Some(names) = &record.names {
            names.borrow_mut().freeze();
            // Intrinsic probes cannot be requested when serving accepted geometry.
            record.nodes.retain(|(id, _), _| !super::identity::Names::is_probe(*id));
            record.answers.retain(|key, _| !super::identity::Names::is_probe(key.node));
            record.outputs.retain(|id, _| !super::identity::Names::is_probe(*id));
            record.nodes.shrink_to_fit();
            record.answers.shrink_to_fit();
            record.outputs.shrink_to_fit();
        }
        record.sealed = true;
        drop(record);
        Some(AcceptedLayout(self))
    }
}

impl AcceptedLayout {
    pub fn serve(&self) -> SolvedMode {
        SolvedMode::Serve(self.0.clone())
    }

    /// Visit canonical immutable leaf outputs without creating a frame or copying geometry.
    pub fn visit_outputs(
        &self,
        mut visit: impl FnMut(LayoutFragmentIdentity, &std::rc::Rc<dyn std::any::Any>),
    ) {
        let record = self.0.0.borrow();
        let Some(names) = &record.names else { return };
        let names = names.borrow();
        for (node, output) in &record.outputs {
            if let Some(identity) = names.identity(*node) {
                (output.publication)(&output.value, "visited: accepted snapshot", *node);
                visit(identity, &output.value);
            } else {
                (output.publication)(&output.value, "discarded: accepted identity has no owner", *node);
            }
        }
    }

    pub fn identity(&self, fragment: SolvedFragment) -> Option<LayoutFragmentIdentity> {
        self.0
            .0
            .borrow()
            .names
            .as_ref()?
            .borrow()
            .identity(fragment.node)
    }

    /// Synchronous document coordinates; no window, frame, build or measure.
    pub fn bounds(&self, fragment: SolvedFragment) -> Option<Bounds<Pixels>> {
        let record = self.0.0.borrow();
        let node = record.nodes.get(&(fragment.node, fragment.pass))?;
        Some(Bounds {
            origin: point(px(fragment.origin[0]), px(fragment.origin[1])),
            size: size(
                px(node.size[0] / fragment.scale),
                px(node.size[1] / fragment.scale),
            ),
        })
    }

    pub fn heap_report(&self, sink: &mut crate::heap_report::HeapSink) {
        self.0.heap_report(sink);
    }
    pub fn nodes(&self) -> usize {
        self.0.nodes()
    }
    pub fn answers(&self) -> usize {
        self.0.answers()
    }
    pub fn outputs(&self) -> usize {
        self.0.outputs()
    }
    pub fn table_bytes(&self) -> usize {
        self.0.table_bytes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::solved::SolvedNode;

    #[test]
    fn geometry_queries_read_the_canonical_node_without_a_frame() {
        let layout = SolvedLayout::default();
        layout.0.borrow_mut().nodes.insert(
            (7, 1),
            SolvedNode {
                size: [80., 24.],
                ..Default::default()
            },
        );
        let accepted = layout.clone().accept().unwrap();
        let fragment = SolvedFragment {
            node: 7,
            pass: 1,
            origin: [10., 20.],
            scale: 2.,
        };
        assert_eq!(
            accepted.bounds(fragment),
            Some(Bounds {
                origin: point(px(10.), px(20.)),
                size: size(px(40.), px(12.)),
            })
        );
        assert!(layout.0.borrow().sealed);
        layout.0.borrow_mut().flow_output_mismatches = 1;
        assert!(
            layout.accept().is_none(),
            "one omitted output refuses the whole candidate"
        );
    }
}
