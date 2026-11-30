//! The flat tree of shadow hosts and slots: parents and chains of nodes.

use super::*;
use html5ever::tendril::TendrilSink;

fn parse(html: &str) -> markup5ever_rcdom::RcDom {
    html5ever::parse_document(markup5ever_rcdom::RcDom::default(), Default::default()).one(html)
}

fn element(node: &Handle, id: &str) -> Option<Handle> {
    if attr_of(node, "id").as_deref() == Some(id) {
        return Some(node.clone());
    }
    let template = match &node.data {
        NodeData::Element {
            template_contents, ..
        } => template_contents.borrow().clone(),
        _ => None,
    };
    let children = node.children.borrow().clone();
    children
        .iter()
        .chain(template.iter())
        .find_map(|c| element(c, id))
}

fn ids(chain: &[Handle]) -> Vec<String> {
    let tag = |n: &Handle| match &n.data {
        NodeData::Element { name, .. } => name.local.to_string(),
        _ => String::new(),
    };
    chain
        .iter()
        .map(|n| attr_of(n, "id").unwrap_or_else(|| tag(n)))
        .collect()
}

#[test]
fn light_children_hang_from_their_slot_and_shadow_nodes_from_the_host() {
    let html = "<div id=host><template shadowrootmode=open>\
        <p id=frame><slot id=main></slot><slot id=side name=side></slot></p>\
        <b id=inner>x</b></template>\
        <i id=light>y</i><u id=aside slot=side>z</u><s id=lost slot=none>w</s></div>";
    let dom = parse(html);
    let document = &dom.document;
    let hosts = ShadowHosts::default();
    let chain = |id| flat_chain(&element(document, id).unwrap(), document, &hosts).map(|c| ids(&c));
    let up = |list: &[&str]| Some(list.iter().map(|s| s.to_string()).collect::<Vec<_>>());
    assert_eq!(
        chain("light"),
        up(&["light", "main", "frame", "host", "body", "html"])
    );
    assert_eq!(
        chain("aside"),
        up(&["aside", "side", "frame", "host", "body", "html"])
    );
    assert_eq!(chain("inner"), up(&["inner", "host", "body", "html"]));
    assert_eq!(chain("lost"), None, "no slot takes it");
}

#[test]
fn template_contents_and_detached_nodes_are_outside() {
    let html = "<template><b id=t>x</b></template><p id=p>y</p>";
    let dom = parse(html);
    let document = &dom.document;
    let hosts = ShadowHosts::default();
    assert!(flat_chain(&element(document, "t").unwrap(), document, &hosts).is_none());
    let p = element(document, "p").unwrap();
    assert!(flat_chain(&p, document, &hosts).is_some());
    let body = dom_parent(&p).unwrap();
    body.children.borrow_mut().retain(|c| !Rc::ptr_eq(c, &p));
    p.parent.set(None);
    assert!(flat_chain(&p, document, &hosts).is_none());
}
