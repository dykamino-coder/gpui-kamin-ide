//! Tests of the value comparison of box trees (`same_tree`, `same_layout_tree_as`).

use super::*;
use crate::dom::{Marks, Text};
use crate::style::computed::Computed;

fn text(s: &str) -> Node {
    Node::Text(Text::from_source(s.into(), None))
}

fn block(children: Vec<Node>) -> Element {
    let mut e = Element::synthetic("div", Computed::default(), Marks::default(), children);
    e.node_id = 7;
    e
}

#[test]
fn copies_with_equal_values_are_the_same_tree() {
    let a = block(vec![text("one"), Node::Element(block(vec![text("two")]))]);
    assert!(same_tree(&a, &a.clone()));
    let rebuilt = block(vec![text("one"), Node::Element(block(vec![text("two")]))]);
    assert!(same_tree(&a, &rebuilt));
}

#[test]
fn a_shared_shell_compares_like_its_box() {
    let a = block(vec![text("one")]);
    let mut shell = a.clone();
    shell.node_id = 0;
    let styles = BoxStyles::of(&a);
    assert!(same_tree_as(&shell, &styles, &a.children, &a));
    let onf = block(vec![text("onf")]);
    assert!(!same_tree_as(&shell, &styles, &onf.children, &a));
    let mut other = a.clone();
    other.tag = "p".into();
    assert!(!same_tree_as(&other, &styles, &a.children, &a));
    let mut restyled = a.clone();
    restyled.style = Computed {
        decor_box: 1,
        ..Computed::default()
    }
    .into();
    assert!(same_shell(&shell, &restyled), "styles are not the shell's");
    assert!(!same_tree_as(
        &shell,
        &BoxStyles::of(&restyled),
        &a.children,
        &a
    ));
    let layered = Element {
        first_letter: Some(Computed::default().into()),
        ..a.clone()
    };
    assert!(!same_tree_as(
        &shell,
        &BoxStyles::of(&layered),
        &a.children,
        &a
    ));
    assert!(same_tree_as(
        &shell,
        &BoxStyles::of(&layered),
        &a.children,
        &layered
    ));
    assert!(same_tree(
        &BoxStyles::of(&layered).apply(&layered),
        &layered
    ));
}

#[test]
fn a_changed_text_or_attribute_differs() {
    let a = block(vec![text("one")]);
    assert!(!same_tree(&a, &block(vec![text("onf")])));
    let mut b = a.clone();
    b.attrs.push(("class".into(), "x".into()));
    assert!(!same_tree(&a, &b));
    assert!(!same_tree(&a, &block(vec![text("one"), text("")])));
}

fn recoloured(e: &Element) -> Element {
    let mut style = Computed::default();
    style.inh.ui.color = Some(crate::style::values::value::Color {
        r: 0.5,
        g: 0.0,
        b: 0.0,
        a: 1.0,
    });
    Element {
        style: style.into(),
        ..e.clone()
    }
}

#[test]
fn paint_only_values_keep_the_layout_of_a_subtree() {
    let inner = block(vec![text("two")]);
    let a = block(vec![text("one"), Node::Element(inner.clone())]);
    let b = block(vec![text("one"), Node::Element(recoloured(&inner))]);
    let mut shell = a.clone();
    shell.node_id = 0;
    let styles = BoxStyles::of(&a);
    assert!(!same_tree_as(&shell, &styles, &a.children, &b));
    assert!(same_layout_tree_as(&shell, &styles, &a.children, &b));
    let onf = block(vec![text("one"), Node::Element(block(vec![text("twp")]))]);
    assert!(
        !same_layout_tree_as(&shell, &styles, &a.children, &onf),
        "texts stay exact"
    );
    let mut classed = b;
    classed.attrs.push(("class".into(), "x".into()));
    assert!(
        !same_layout_tree_as(&shell, &styles, &a.children, &classed),
        "attributes stay exact"
    );
}

#[test]
fn a_root_box_ignores_paint_only_values_class_and_data_attributes() {
    let a = block(vec![]);
    let mut b = recoloured(&a);
    b.attrs.push(("class".into(), "alt".into()));
    b.attrs.push(("data-k".into(), "1".into()));
    assert!(!same_box(&a, &b));
    assert!(same_layout_box(&a, &b));
    let mut c = b.clone();
    c.attrs.push(("id".into(), "x".into()));
    assert!(!same_layout_box(&a, &c), "other attributes stay exact");
    let mut d = b.clone();
    d.node_id += 1;
    assert!(!same_layout_box(&a, &d));
}

#[test]
fn cascaded_values_decide_a_rebuilt_tree_before_its_styles_are_computed() {
    let inner = block(vec![text("two")]);
    let a = block(vec![text("one"), Node::Element(inner.clone())]);
    let rebuilt = block(vec![text("one"), Node::Element(inner.clone())]);
    assert!(same_cascaded_tree(
        &a,
        &rebuilt,
        false,
        &mut CascadedMemo::default()
    ));
    let b = block(vec![text("one"), Node::Element(recoloured(&inner))]);
    assert!(
        !same_cascaded_tree(&a, &b, false, &mut CascadedMemo::default()),
        "a colour is not exact"
    );
    assert!(
        same_cascaded_tree(&a, &b, true, &mut CascadedMemo::default()),
        "but lays out the same"
    );
    let mut boxed = inner.clone();
    boxed.style = Computed {
        decor_box: 1,
        ..Computed::default()
    }
    .into();
    let c = block(vec![text("one"), Node::Element(boxed)]);
    assert!(
        !same_cascaded_tree(&a, &c, true, &mut CascadedMemo::default()),
        "layout values stay exact"
    );
    let d = block(vec![text("onf"), Node::Element(inner.clone())]);
    assert!(
        !same_cascaded_tree(&a, &d, true, &mut CascadedMemo::default()),
        "texts stay exact"
    );
    let mut e = rebuilt;
    e.node_id += 1;
    assert!(
        !same_cascaded_tree(&a, &e, true, &mut CascadedMemo::default()),
        "node ids stay exact"
    );
    assert!(same_cascaded_box(
        &inner,
        &recoloured(&inner),
        true,
        &mut CascadedMemo::default()
    ));
    assert!(!same_cascaded_box(
        &inner,
        &recoloured(&inner),
        false,
        &mut CascadedMemo::default()
    ));
}

#[test]
fn a_memo_decides_pairs_of_the_same_group_owners_once_and_each_box_by_itself() {
    let inner = block(vec![text("two")]);
    let red = recoloured(&inner);
    let (copy, red_copy) = (inner.clone(), red.clone());
    let mut boxed = inner.clone();
    boxed.style = Computed {
        decor_box: 2,
        ..inner.style.cascaded().clone()
    }
    .into();
    let mut memo = CascadedMemo::default();
    assert!(same_cascaded_box(&inner, &red, true, &mut memo));
    assert!(!same_cascaded_box(&inner, &red, false, &mut memo));
    assert!(
        same_cascaded_box(&copy, &red_copy, true, &mut memo),
        "same owners"
    );
    assert!(!same_cascaded_box(&copy, &red_copy, false, &mut memo));
    assert!(
        !same_cascaded_box(&boxed, &red, true, &mut memo),
        "same owners, another decorating box"
    );
}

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
