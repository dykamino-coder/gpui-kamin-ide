//! The `@namespace` prologue: only kept rules move it (css-namespaces-3 §2).

use super::*;

/// Whether the sheet `css` keeps its rule whose selector reads the prefix
/// `s`: a selector with an undeclared prefix is invalid.
fn declares_s(css: &str) -> bool {
    let rules = crate::style::css::parse_stylesheet(css).expect("a sheet");
    rules.iter().any(|r| r.sel.tag.as_deref() == Some("rect"))
}

const SVG: &str = "@namespace s \"http://www.w3.org/2000/svg\";";

#[test]
fn ignored_rules_keep_the_prologue_open() {
    for before in [
        "@not-a-real-rule;",
        "@not-a-real-rule {}",
        "@media screen;",
        "@charset \"utf-8\";",
        "@namespace 1bad \"x\";",
        "p..q { color: red }",
        "@layer a;",
        "@import url(a.css);",
        "@namespace h \"http://www.w3.org/1999/xhtml\";",
    ] {
        let css = format!("{before}\n{SVG}\ns|rect {{ color: green }}");
        assert!(declares_s(&css), "{before}");
    }
}

#[test]
fn kept_rules_close_the_prologue() {
    for before in [
        "p { color: red }",
        "@media print {}",
        "@supports (display: grid) {}",
        "@layer a {}",
        "@namespace h \"http://www.w3.org/1999/xhtml\"; @layer a;",
        "@import url(a.css); @layer a;",
    ] {
        let css = format!("{before}\n{SVG}\ns|rect {{ color: green }}");
        assert!(!declares_s(&css), "{before}");
    }
}

#[test]
fn a_namespace_inside_a_block_is_ignored() {
    let css = format!("@media all {{ {SVG} }}\ns|rect {{ color: green }}");
    assert!(!declares_s(&css));
}

#[test]
fn states_follow_the_rule_order() {
    use Kept::*;
    let run = |rules: &[Kept]| (rules.iter()).fold(Prologue::default(), |p, &r| p.after(r));
    assert_eq!(run(&[LayerStatement, LayerStatement]), Prologue::Layers);
    assert_eq!(run(&[LayerStatement, Import, Namespace]), Prologue::Imports);
    assert_eq!(run(&[Namespace, LayerStatement]), Prologue::Closed);
    assert_eq!(run(&[Other, Import]), Prologue::Closed);
    assert_eq!(at_name("  @NameSpace s \"x\""), "@namespace");
    assert_eq!(at_name("@media(width>1px)"), "@media");
}
