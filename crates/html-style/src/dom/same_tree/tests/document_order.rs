//! What a restyled block hands the boxes after it in document order
//! (`same_document_order`).

use super::*;
use crate::style::computed::Computed;

#[test]
fn only_generated_content_and_display_reach_the_boxes_after_a_block() {
    let styled = |c: Computed| {
        let mut e = block(vec![text("two")]);
        e.style = c.into();
        Node::Element(e)
    };
    let a = block(vec![styled(Computed::default())]);
    let wider = block(vec![styled(Computed {
        decor_box: 1,
        ..Computed::default()
    })]);
    assert!(
        same_document_order(&a, &wider),
        "a layout value stays in the block"
    );
    let mut counted = Computed::default();
    counted.reset_generated.counter_increment = Some("n".into());
    assert!(
        !same_document_order(&a, &block(vec![styled(counted)])),
        "a counter reaches on"
    );
    let mut listed = Computed::default();
    listed.reset_box_layout.display = Some(crate::style::computed::Display::ListItem);
    assert!(
        !same_document_order(&a, &block(vec![styled(listed)])),
        "a list item counts"
    );
}

#[test]
fn a_started_transition_reaches_on_only_through_generated_content_or_display() {
    let animated = |frame: Computed| {
        let mut e = block(vec![text("two")]);
        e.anim = Some(std::rc::Rc::new(vec![
            (0.0, frame),
            (1.0, Computed::default()),
        ]));
        block(vec![Node::Element(e)])
    };
    let a = block(vec![Node::Element(block(vec![text("two")]))]);
    let faded = Computed {
        decor_box: 1,
        ..Computed::default()
    };
    assert!(
        same_document_order(&a, &animated(faded)),
        "a transition of other values stays in the block"
    );
    let mut listed = Computed::default();
    listed.reset_box_layout.display = Some(crate::style::computed::Display::ListItem);
    assert!(
        !same_document_order(&a, &animated(listed)),
        "a frame that counts reaches on"
    );
    let mut counted = Computed::default();
    counted.reset_generated.counter_increment = Some("n".into());
    assert!(!same_document_order(&animated(counted), &a));
    let mut moved = animated(Computed::default());
    moved.attrs.push(("value".into(), "3".into()));
    assert!(!same_document_order(&a, &moved), "attributes stay exact");
}
