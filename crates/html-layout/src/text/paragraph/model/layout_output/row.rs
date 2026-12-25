//! Physical inline boxes produced by the word-and-atom row formatter.

use super::{FlowNode, FlowOutputs, Piece, Rc, text_node};
use crate::{
    hooks::{IntoHooked, Wrap},
    layout::fragment::geometry::Node,
};
use gpui::{AnyElement, App, Bounds, LayoutId, Pixels, Window, point, px, size};
use std::cell::RefCell;

pub(crate) struct RowOutput {
    node: Option<FlowNode>,
    pieces: Vec<Rc<RefCell<Option<Node>>>>,
    spans: Vec<(crate::dom::BoxId, usize, usize)>,
    open: Vec<(crate::dom::BoxId, usize)>,
}

impl RowOutput {
    pub(crate) fn new(pieces: &[Piece], opts: &crate::layout::options::RenderOpts) -> Self {
        Self {
            node: gpui::document_layout_naming().then(|| text_node(pieces, opts)),
            pieces: Vec::new(),
            spans: Vec::new(),
            open: Vec::new(),
        }
    }

    pub(crate) fn boundary(
        &mut self,
        piece: &Piece,
        opts: &crate::layout::options::RenderOpts,
    ) -> bool {
        if self.node.is_none() {
            return false;
        }
        let Piece::Text { text, style } = piece else {
            return false;
        };
        if !text.is_empty() {
            return false;
        }
        let Some((marker, start, _)) = style.reset_context.spacer_edge else {
            return false;
        };
        let Some(owner) = opts.cx.doc().boxes.borrow().marker_box(marker) else {
            return true;
        };
        if start {
            self.open.push((owner, self.pieces.len()));
        } else if let Some(index) = self.open.iter().rposition(|&(node, _)| node == owner) {
            let (node, start) = self.open.remove(index);
            self.spans.push((node, start, self.pieces.len()));
        }
        true
    }

    pub(crate) fn piece(&mut self, child: AnyElement) -> AnyElement {
        if self.node.is_none() {
            return child;
        }
        let slot = Rc::new(RefCell::new(None));
        self.pieces.push(slot.clone());
        RowPiece { child, slot }.hooked()
    }

    pub(crate) fn row(self, child: AnyElement) -> AnyElement {
        if self.node.is_none() {
            return child;
        }
        PhysicalRow {
            child,
            output: self,
        }
        .hooked()
    }

    fn publish(&self, bounds: Bounds<Pixels>, window: &Window) {
        let node = self.node.as_ref().unwrap();
        let text: &RefCell<crate::layout::fragment::flow::TextOutput> = node.text.as_ref().unwrap();
        let mut output = text.borrow_mut();
        output.inline.clear();
        let parts: Vec<_> = self
            .pieces
            .iter()
            .map(|slot| {
                slot.borrow()
                    .and_then(|node| node.read(window).map(|layout| layout.normal))
            })
            .collect();
        for &(owner, start, end) in &self.spans {
            let Some(index) = output.spans.iter().position(|(_, node)| *node == owner) else {
                continue;
            };
            let metrics = output.metrics[index];
            let mut rows: Vec<Bounds<Pixels>> = Vec::new();
            for part in parts[start..end].iter().flatten() {
                if let Some(row) = rows.last_mut().filter(|row| row.origin.y == part.origin.y) {
                    *row = row.union(part);
                } else {
                    rows.push(*part);
                }
            }
            if rows.is_empty() {
                let anchor = parts
                    .get(start)
                    .copied()
                    .flatten()
                    .map(|p| p.origin)
                    .or_else(|| {
                        parts[..start]
                            .iter()
                            .rev()
                            .flatten()
                            .next()
                            .map(|p| point(p.right(), p.top()))
                    })
                    .unwrap_or(bounds.origin);
                rows.push(Bounds::new(
                    anchor,
                    size(px(0.), px(metrics.ascent + metrics.descent)),
                ));
            }
            let last = rows.len() - 1;
            for (index, row) in rows.into_iter().enumerate() {
                let left = if index == 0 { metrics.edges[3] } else { 0. };
                let right = if index == last { metrics.edges[1] } else { 0. };
                output.inline.push((
                    owner,
                    Bounds::new(
                        row.origin
                            + point(
                                -px(left),
                                (row.size.height - px(metrics.ascent + metrics.descent)) / 2.
                                    - px(metrics.edges[0]),
                            ),
                        size(
                            row.size.width + px(left + right),
                            px(metrics.ascent
                                + metrics.descent
                                + metrics.edges[0]
                                + metrics.edges[2]),
                        ),
                    ),
                ));
            }
        }
        output.publication_event("completed: physical row", 0);
    }
}

struct RowPiece {
    child: AnyElement,
    slot: Rc<RefCell<Option<Node>>>,
}

impl Wrap for RowPiece {
    fn paint_boundary(&self) -> bool {
        false
    }
    fn dispatch_node(&self) -> bool {
        false
    }
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }
    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        let id = self.child.request_layout(window, cx);
        let slot: &RefCell<Option<Node>> = &self.slot;
        *slot.borrow_mut() = Some(Node::capture(id, window));
        id
    }
}

struct PhysicalRow {
    child: AnyElement,
    output: RowOutput,
}

impl Wrap for PhysicalRow {
    fn paint_boundary(&self) -> bool {
        false
    }
    fn dispatch_node(&self) -> bool {
        false
    }
    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }
    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        let id = self.child.request_layout(window, cx);
        window.set_leaf_outputs(
            id,
            Rc::new(FlowOutputs::new(self.output.node.clone(), None)),
        );
        id
    }
    fn prepaint(&mut self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        self.child.prepaint(window, cx);
        self.output.publish(bounds, window);
    }
    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        crate::hooks::paint_reopen(window, |window| self.child.paint(window, cx));
    }
}
