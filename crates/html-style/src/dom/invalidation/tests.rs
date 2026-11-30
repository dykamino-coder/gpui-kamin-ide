//! Tests of the restyle invalidation of attribute mutations (`Invalidation`).

use super::*;

fn alt_on(id: u64) -> Changed {
    Changed {
        elements: vec![id],
        classes: vec!["alt".into()],
        attrs: vec!["class".into()],
        ..Changed::default()
    }
}

fn restyled(css: &str, changed: Changed, tree: &[(&str, &str, u64)]) -> Option<Vec<u64>> {
    let rules = crate::style::css::parse_stylesheet(css).unwrap();
    let mut invalidation = Invalidation::new(changed);
    invalidation.prepare(&rules, false);
    for &(tag, class, id) in tree {
        invalidation.visit(&rules, tag, &[("class".into(), class.into())], id);
    }
    invalidation.finish().map(<[u64]>::to_vec)
}

const TREE: [(&str, &str, u64); 4] = [
    ("p", "t1", 1),
    ("p", "t2", 2),
    ("body", "", 3),
    ("html", "alt", 4),
];

#[test]
fn a_class_restyles_its_element_and_the_subjects_of_the_rules_that_read_it() {
    let css = "html,body{color:black} html.alt body{color:#111} p{margin:0} .t1{font-style:italic}";
    assert_eq!(restyled(css, alt_on(4), &TREE), Some(vec![4, 3]));
    let unread = "html,body{color:black} .t1{font-style:italic}";
    assert_eq!(restyled(unread, alt_on(4), &TREE), Some(vec![4]));
    let paragraphs = ".alt .t2{color:red} .alt + p{color:blue}";
    assert_eq!(restyled(paragraphs, alt_on(4), &TREE), Some(vec![4, 1, 2]));
}

#[test]
fn arguments_and_attribute_selectors_read_their_names() {
    for css in [
        "p:is(.alt *){color:red}",
        "p:not(.alt p){color:red}",
        "p:has(.alt){color:red}",
        "p[class~=alt]{color:red}",
        "p:nth-child(2 of .alt){color:red}",
    ] {
        assert_eq!(
            restyled(css, alt_on(4), &TREE),
            Some(vec![4, 1, 2]),
            "{css}"
        );
    }
}

#[test]
fn an_unparsed_selector_reads_a_name_only_as_a_whole_identifier() {
    for (raw, read) in [
        ("backdrop", false),
        ("nth-child(2 of .b)", true),
        ("nth-child(2 of .a-b)", false),
        ("is(.B, p)", true),
        ("not([data-b])", false),
        ("x\\62", false),
        ("is(.\\62 )", true),
        ("where(.a\\.5>:not(:checked))", false),
    ] {
        let changed = Changed {
            elements: vec![1],
            classes: vec!["b".into()],
            attrs: vec!["class".into()],
            ..Changed::default()
        };
        let mut sel = crate::style::css::parse_stylesheet("p{color:red}").unwrap()[0]
            .sel
            .clone();
        sel.also = vec![raw.into()];
        assert_eq!(reads(&sel, &changed), read, "{raw}");
    }
}

#[test]
fn a_dependent_rule_without_subject_features_restyles_anything() {
    for css in [
        ".alt *{color:red}",
        ".alt ::before{content:'x'}",
        ".alt :is(p){color:red}",
    ] {
        assert_eq!(restyled(css, alt_on(4), &TREE), None, "{css}");
    }
    let rules = crate::style::css::parse_stylesheet("html.alt body{color:red}").unwrap();
    let mut shadowed = Invalidation::new(alt_on(4));
    shadowed.prepare(&rules, true);
    assert_eq!(shadowed.finish(), None, "shadow trees are not followed");
    assert_eq!(Invalidation::new(alt_on(4)).finish(), None, "rules unknown");
}

#[test]
fn many_restyled_elements_give_up_the_set() {
    let tree: Vec<_> = (1..=LIMIT as u64 + 1).map(|id| ("p", "", id)).collect();
    assert_eq!(restyled(".alt p{color:red}", alt_on(99), &tree), None);
    assert_eq!(
        restyled(".alt p{color:red}", alt_on(99), &tree[..LIMIT]).map(|v| v.len()),
        Some(LIMIT + 1)
    );
}

#[test]
fn checked_state_dependencies_restyle_subjects_after_owner_changes() {
    for attr in [
        "form", "id", "name", "checked", "selected", "size", "multiple", "type", "disabled",
    ] {
        let changed = Changed {
            elements: vec![4],
            classes: vec![],
            attrs: vec![attr.into()],
            ..Changed::default()
        };
        for css in [
            "p:checked{color:red}",
            "p:has(:checked){color:red}",
            "p:is(:checked){color:red}",
            "p:not(:checked){color:red}",
        ] {
            assert_eq!(
                restyled(css, changed.clone(), &TREE),
                Some(vec![4, 1, 2]),
                "{attr}: {css}"
            );
        }
    }
}

#[test]
fn a_state_restyles_the_subjects_of_the_rules_that_read_it_in_any_compound() {
    let hovered = Changed {
        elements: vec![4],
        states: crate::style::css::ElementState::HOVER,
        ..Changed::default()
    };
    let css = "html:hover .t1{color:red} p:focus{color:blue}";
    assert_eq!(restyled(css, hovered.clone(), &TREE), Some(vec![4, 1]));
    let unread = "p:focus{color:blue} .t1{color:red}";
    assert_eq!(restyled(unread, hovered, &TREE), Some(vec![4]));
}
