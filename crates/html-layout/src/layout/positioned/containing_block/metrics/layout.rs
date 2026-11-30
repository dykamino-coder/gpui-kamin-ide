//! Исходный normal layout при известной ширине; снимок отделён от живых LayoutId.

use crate::dom::{Element, Node};
use crate::hooks::{IntoHooked, Wrap};
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use gpui::{AnyElement, App, LayoutId, Window};
use std::rc::Rc;

mod native;
mod source;
pub(crate) use native::Native;
pub use source::collect;
#[test_pub]
pub(crate) use source::{collect_nodes, collect_paged};

pub(crate) fn contains_positioned(e: &Element) -> bool {
    any_box(e, |e| crate::layout::box_kind::out_of_flow(&e.style.used()))
}

/// An absolute or fixed box (an independent continuation flow) in the subtree.
pub(crate) fn contains_oof_box(e: &Element) -> bool {
    any_box(e, |e| {
        crate::style::flow::absolutely_positioned(e.style.used().reset_positioned.position)
    })
}

/// Any box in the subtree, including its root, that satisfies the predicate.
pub(super) fn any_box(e: &Element, hit: impl Fn(&Element) -> bool) -> bool {
    let mut pending = vec![e];
    while let Some(e) = pending.pop() {
        if hit(e) {
            return true;
        }
        pending.extend(e.children.iter().filter_map(|n| match n {
            Node::Element(c) => Some(c),
            _ => None,
        }));
    }
    false
}

#[test_pub]
pub(crate) type PageSource = Rc<dyn Fn((f32, f32), &mut Window, &mut App) -> Rc<super::Snapshot>>;

type Build = Box<dyn FnOnce(RenderOpts) -> AnyElement>;

/// Построение, которому нужен Window, переносится в request_layout, без prepaint.
#[test_pub]
pub(crate) fn defer(
    kids: Vec<Node>,
    parent: BoxStyle,
    width: Option<f32>,
    host_box: Option<(f32, Option<f32>)>,
    mut opts: RenderOpts,
    build: impl FnOnce(RenderOpts) -> AnyElement + 'static,
) -> AnyElement {
    if opts.cx.position.geometry_record.is_some()
        || !kids
            .iter()
            .any(|n| matches!(n, Node::Element(e) if contains_positioned(e)))
        || width.is_none()
    {
        return build(opts);
    }
    // Callback строит потомков после закрытия исходных LayerScope. Их очереди
    // принадлежат прежним CB, включая transform-предка для вложенного fixed.
    opts.cx.position.state = opts.cx.position.state.retain().resume();
    Original {
        kids,
        parent,
        width: width.unwrap(),
        host_box,
        opts,
        build: Some(Box::new(build)),
        child: None,
    }
    .hooked()
}

struct Original {
    kids: Vec<Node>,
    parent: BoxStyle,
    width: f32,
    host_box: Option<(f32, Option<f32>)>,
    opts: RenderOpts,
    build: Option<Build>,
    child: Option<AnyElement>,
}

impl Wrap for Original {
    fn child(&mut self) -> &mut AnyElement {
        self.child
            .as_mut()
            .expect("original layout built the fragment tree")
    }
    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        let geometry = collect_nodes(
            &self.kids,
            &self.parent,
            self.width,
            self.host_box,
            &self.opts,
            window,
            cx,
        );
        self.opts.cx.position.geometry = Some(geometry);
        let build = self
            .build
            .take()
            .expect("one original geometry pass per layout element");
        self.child = Some(build(self.opts.clone()));
        self.child().request_layout(window, cx)
    }
}
