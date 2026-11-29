//! Scrolling of a box's build: the overflow owner, the native target and node.

use std::rc::Rc;

#[derive(Clone, Default)]
pub(crate) struct ScrollContext {
    /// The scrollport the box is built in (`scroll_extent::Frame`).
    pub(crate) frame: Option<crate::interactive::scroll_extent::Frame>,
    /// Native scroll handle offered to this CSS box by its scroll-area builder.
    pub(crate) target: Option<Rc<crate::interactive::scroll_target::Target>>,
    /// Native scroll node whose content the box is built in: the innermost
    /// scroll container around it, `None` outside any (or under a box hung
    /// on the viewport). A containing-block layer opened here records it, so
    /// a box laid out in the layer takes the layer's coordinates
    /// (`Positioning::layer_node`).
    pub(crate) node: Option<gpui::ScrollHandle>,
}

impl ScrollContext {
    /// The context of a scroll container's content: the container offers its
    /// native handle (`target`), owns the overflow (`frame`), and its node is
    /// the space the content is built in (`node`). One step, so the three
    /// never disagree.
    pub(crate) fn enter(
        &mut self,
        target: Rc<crate::interactive::scroll_target::Target>,
        frame: Option<crate::interactive::scroll_extent::Frame>,
        node: gpui::ScrollHandle,
    ) {
        self.target = Some(target);
        self.frame = frame;
        self.node = Some(node);
    }
}
