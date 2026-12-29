//! Edits of the attributes the state of a control derives from: the revised
//! document equals a fresh build, on the control and wherever a rule reads
//! its state. An attribute other than `class` and `data-*` restyles the whole
//! document today (`Document::invalidation`).

use super::states::source;
use super::{state, tree};
use crate::Mutation;
use crate::document::Document;

/// `body` once for every value of the place `@`, each revision against a fresh
/// build. A value other than the first one changes the tree.
fn series(rules: &str, body: &str, values: &[&str]) {
    let page = |value: &&str| {
        format!(
            "<!doctype html><html><head><style>{rules}</style></head><body>{}</body></html>",
            body.replace('@', value)
        )
    };
    let mut doc = Document::builder(&page(&values[0]), "").build().unwrap();
    let first = tree(&doc);
    for value in &values[1..] {
        let markup = page(value);
        assert!(doc.update(&markup, "").unwrap().changed());
        let fresh = Document::builder(&markup, "").build().unwrap();
        assert_eq!(tree(&doc), tree(&fresh), "{markup}");
        assert_eq!(state(&doc), state(&fresh), "{markup}");
        if value != &values[0] {
            assert_ne!(tree(&doc), first, "{markup}: the state changes nothing");
        }
    }
}

#[test]
fn a_disabled_fieldset_restyles_the_controls_below_it_after_an_edit() {
    series(
        ":disabled{background:#eee}input:enabled{color:#123}p:has(:disabled){color:#321}\
         fieldset fieldset:disabled u{color:#456}",
        "<fieldset@><legend><input></legend><p><input></p>\
         <fieldset><p><u>a</u><button>b</button></p></fieldset></fieldset><p><input></p>",
        &["", " disabled", "", " disabled"],
    );
}

#[test]
fn a_disabled_group_restyles_its_options_after_an_edit() {
    series(
        "option:disabled{color:#999}option:enabled{color:#123}",
        "<select size=3><optgroup label=g@><option>a<option>b</optgroup><option>c</select>",
        &["", " disabled", ""],
    );
}

#[test]
fn a_value_hides_the_placeholder_state_after_an_edit() {
    series(
        "input:placeholder-shown{background:#eee}input:not(:placeholder-shown) + b{color:#123}",
        "<input placeholder=p@><b>x</b>",
        &["", " value=v", " value", " value=w", ""],
    );
}

#[test]
fn own_attributes_restyle_the_control_after_an_edit() {
    series(
        ":required{background:#eee}input:optional{color:#123}",
        "<input@><p>x</p>",
        &["", " required", " required type=submit", ""],
    );
    series(
        "input:read-only{background:#eee}p:read-write{color:#123}",
        "<input@><p>x</p>",
        &["", " readonly", " type=checkbox", ""],
    );
    series(
        "p:read-write{color:#123}",
        "<div@><p>x</p></div>",
        &["", " contenteditable", ""],
    );
}

const FILLED: &str = "textarea:placeholder-shown{background:#eee}\
    textarea:not(:placeholder-shown) + b{color:#123}";

#[test]
fn the_text_of_a_textarea_hides_its_placeholder_state_after_an_edit() {
    let body = "<textarea placeholder=x>@</textarea><b>x</b>";
    // The markup of an empty control has no text node: a child comes and goes,
    // which restyles the whole document (`Batch::changes_children`).
    series(FILLED, body, &["", "y", "", "z"]);
    // The same text node: a text that is or becomes blank restyles the whole
    // document (`revision::text::editable`), another edit is taken in place
    // and leaves the state as it is.
    let page = |text| format!("<style>{FILLED}</style>{}", body.replace('@', text));
    let mut doc = Document::builder(&page("y"), "").build().unwrap();
    let mut at = vec![doc.source_dom()];
    let text = loop {
        let node = at.pop().expect("the text of the control");
        if let markup5ever_rcdom::NodeData::Text { contents } = &node.data
            && &**contents.borrow() == "y"
        {
            break node;
        }
        at.extend(node.children.borrow().iter().cloned());
    };
    for data in ["", "y", "yy", " ", "z", ""] {
        let edit = Mutation::CharacterData {
            node: text.clone(),
            data: data.into(),
        };
        assert!(doc.apply(&[edit], "").unwrap().changed(), "{data:?}");
        let fresh = Document::builder(&page(data), "").build().unwrap();
        assert_eq!(tree(&doc), tree(&fresh), "{data:?}");
    }
}

#[test]
fn the_first_legend_of_a_disabled_fieldset_changes_with_its_siblings() {
    // An inserted or removed child restyles the whole document
    // (`Batch::changes_children`).
    let (one, two) = (
        "<legend id=one><input><b>a</b></legend>",
        "<legend id=two><input><b>b</b></legend>",
    );
    let page = |legends: &[&str]| {
        format!(
            "<style>input:disabled{{background:#eee}}input:enabled + b{{color:#123}}</style>\
             <fieldset id=set disabled>{}</fieldset>",
            legends.concat()
        )
    };
    let mut doc = Document::builder(&page(&[one, two]), "").build().unwrap();
    let node = |id| doc.source_node(&source(&doc.source_dom(), id).unwrap());
    let set = node("set").unwrap();
    let (first, second) = (node("one").unwrap(), node("two").unwrap());
    let before = |child: &crate::SourceNode, next: &crate::SourceNode| Mutation::InsertBefore {
        parent: set.clone(),
        child: child.clone(),
        before: Some(next.handle().clone()),
    };
    let remove = Mutation::RemoveChild {
        parent: set.handle().clone(),
        child: first.handle().clone(),
    };
    for (edit, legends) in [
        (remove, &[two][..]),
        (before(&first, &second), &[one, two]),
        (before(&second, &first), &[two, one]),
    ] {
        doc.apply(&[edit], "").unwrap();
        let fresh = Document::builder(&page(legends), "").build().unwrap();
        assert_eq!(tree(&doc), tree(&fresh), "{legends:?}");
        assert_eq!(state(&doc), state(&fresh), "{legends:?}");
    }
}
