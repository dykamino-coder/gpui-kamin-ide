//! Tests of `document::boxes::flows` that build a kamin-html document or render.

use crate::document::Document;
use crate::dom::Node;

fn paragraph(nodes: &[Node]) -> &[Node] {
    let mut pending = vec![nodes.iter()];
    while let Some(siblings) = pending.last_mut() {
        match siblings.next() {
            Some(Node::Element(e)) if e.tag == "p" => return &e.children,
            Some(Node::Element(e)) => pending.push(e.children.iter()),
            Some(Node::Text(_)) => {}
            None => {
                pending.pop();
            }
        }
    }
    panic!("no paragraph")
}

#[test]
fn a_republished_flow_forgets_the_address_of_its_old_slice() {
    let mut doc = Document::builder("<div><p>one</p></div>", "")
        .build()
        .unwrap();
    let old = doc.nodes.clone();
    let id = doc
        .state
        .boxes
        .borrow()
        .flow(paragraph(&old))
        .expect("flow");
    doc.update("<div><p>two</p></div>", "").unwrap();
    let boxes = doc.state.boxes.borrow();
    assert_eq!(
        boxes.flow(paragraph(&doc.nodes)),
        Some(id),
        "the box is kept"
    );
    // The old slice is not the published one any more, though its text
    // has the same source.
    assert_eq!(boxes.flow(paragraph(&old)), None);
}

#[test]
fn a_copied_slice_with_the_same_sources_is_not_the_published_flow() {
    let doc = Document::builder("<div><p>one</p></div>", "")
        .build()
        .unwrap();
    let published = paragraph(&doc.nodes);
    let copy: Vec<Node> = published.to_vec();
    let boxes = doc.state.boxes.borrow();
    assert!(boxes.flow(published).is_some());
    assert_eq!(boxes.flow(&copy), None);
}
