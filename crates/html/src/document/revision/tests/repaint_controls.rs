//! Edits of the attributes the state of a control derives from: the revised
//! document equals a fresh build, on the control and wherever a rule reads
//! its state. An attribute other than `class` and `data-*` restyles the whole
//! document today (`Document::invalidation`).

use super::{state, tree};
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
