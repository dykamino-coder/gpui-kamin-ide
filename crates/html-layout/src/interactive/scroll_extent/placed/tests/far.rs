//! Far subtrees explicitly carry valid local rectangles; source changes invalidate them.
use super::*;
use crate::dom::{Element, Node};
use crate::style::computed::Computed;

#[gpui::test]
fn placed_prepaint_far_carries_and_invalidates(cx: &mut TestAppContext) {
    let child = Element::synthetic("div", Computed::default(), Default::default(), vec![]);
    let source = Rc::new(RefCell::new(Element::synthetic(
        "div",
        Computed::default(),
        Default::default(),
        vec![Node::Element(child.clone())],
    )));
    let frame = Frame::default();
    let paints = Rc::new(Cell::new(0));
    let (f, s, n) = (frame.clone(), source.clone(), paints.clone());
    let (_, vcx) = cx.add_window_view(|_, _| {
        Probe(Rc::new(move |window, id| {
            within(&f, Point::default(), Point::default(), window, |window| {
                if !far(&s.borrow(), id, window) {
                    n.set(n.get() + 1);
                    for node in s.borrow().children.iter() {
                        if let Node::Element(e) = node {
                            report(window, e.node_id, rect(20., 30.));
                        }
                    }
                }
            });
        }))
    });
    draw(vcx);
    let first = paints.get();
    for _ in 0..3 {
        draw(vcx);
        assert_eq!(paints.get(), first, "unchanged far subtree should carry");
        assert_eq!(
            frame.placed.borrow().rects[&(child.node_id, 0)],
            rect(20., 30.)
        );
        let sources = frame.placed_sources.take();
        assert_eq!(sources.far.len(), 1);
        frame.placed_sources.set(sources);
    }
    source.borrow_mut().children = Default::default();
    draw(vcx);
    assert_eq!(
        paints.get(),
        first + 1,
        "changed source needs real prepaint"
    );
    assert!(frame.placed.borrow().rects.is_empty());
}
