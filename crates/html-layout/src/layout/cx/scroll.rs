//! Прокрутка: владелец overflow, нативная цель и цепь sticky-проекций.

use std::rc::Rc;

#[derive(Clone, Default)]
pub struct ScrollContext {
    /// Scrollable overflow owner captured by probes and deferred text elements.
    pub frame: Option<crate::interactive::scroll_extent::Frame>,
    /// Native scroll handle offered to this CSS box by its scroll-area builder.
    pub target: Option<Rc<crate::interactive::scroll_target::Target>>,
    /// Native scroll node whose content the box is built in: the innermost
    /// scroll container around it, `None` outside any (or under a box hung
    /// on the viewport). A containing-block layer opened here records it, so
    /// a box laid out in the layer takes the layer's coordinates
    /// (`Positioning::layer_node`).
    pub node: Option<gpui::ScrollHandle>,
    /// Chain of the sticky boxes and reversed scroll projections the box is
    /// built inside (`ShiftLink`): its scroll-extent probes subtract their
    /// paint-time shifts.
    pub sticky: Option<crate::interactive::scroll_extent::StickyShift>,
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
