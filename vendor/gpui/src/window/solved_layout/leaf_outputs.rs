//! A transparent leaf wrapper can publish the child's outputs with its own fragment data.

use super::*;

impl Window {
    /// Replace a just-requested leaf's outputs, without introducing a layout node.
    /// A serving leaf receives the accepted output immediately.
    pub fn set_leaf_outputs(&self, id: LayoutId, outputs: std::rc::Rc<dyn LeafOutputs>) {
        if let Some(session) = self.solved.borrow_mut().as_mut() {
            session.set_leaf_outputs(self.current_tree(), id, outputs);
        }
    }
}
