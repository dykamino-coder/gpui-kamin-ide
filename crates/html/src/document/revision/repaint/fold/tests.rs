//! Свёртка сохраняет некурсорные факты main и не добавляет вычислений каскада.

use super::*;
use crate::style::cascade::inherit::{BoxParents, ParentFacts};

fn baseline(folded: Folded, html: &Computed, body: &Computed, vcx: ValueCx<'_>) -> BoxStyle {
    // Алгоритм origin/main: только каскад html, затем одна свёртка body.
    let html = BoxStyle::from(html.clone());
    if folded.body {
        BoxStyle::from(inherit_unwrapped(&html, body, vcx))
    } else {
        html
    }
}

fn check_facts(html_css: &str, body_css: &str, doctype: &str) {
    let source = format!(
        "{doctype}<html contenteditable style='{html_css}'><body style='{body_css}'><div style='writing-mode:horizontal-tb'>text</div>"
    );
    let parsed = crate::document::parsed::parse(&source, "");
    let find = |tag| {
        crate::dom::test_support::find(&parsed.nodes, &|e| e.tag == tag)
            .unwrap()
            .style
            .cascaded()
    };
    let (html, body, child) = (find("html"), find("body"), find("div"));
    let vcx = parsed.values();
    for folded in [
        Folded {
            html: true,
            body: false,
        },
        Folded {
            html: true,
            body: true,
        },
        Folded {
            html: false,
            body: true,
        },
    ] {
        let expected = baseline(folded, html, body, vcx);
        let mut actual = parent(folded, html, body, vcx);
        assert_eq!(
            actual.tree.selection.no_select(),
            expected.tree.selection.no_select()
        );
        actual
            .tree
            .selection
            .set_editable(expected.tree.selection.editable());
        actual
            .tree
            .selection
            .set_control(expected.tree.selection.control());
        assert!(
            actual.same_box_values(&expected),
            "{source}, body={}",
            folded.body
        );
        assert_eq!(
            ParentFacts::of(BoxParents::same(&actual), vcx),
            ParentFacts::of(BoxParents::same(&expected), vcx),
            "{source}"
        );
        let actual_child = crate::style::cascade::inherit::inherit_unpainted(&actual, child, vcx);
        let expected_child =
            crate::style::cascade::inherit::inherit_unpainted(&expected, child, vcx);
        assert!(actual_child.same_box_values(&expected_child), "{source}");
    }
}

#[test]
fn folded_cursor_preserves_main_parent_and_child_facts() {
    for doctype in ["<!doctype html>", ""] {
        for (html, body) in [
            (
                "font-size:150%;direction:rtl;writing-mode:vertical-rl",
                "font-size:2em",
            ),
            (
                "writing-mode:sideways-lr;line-height:2;user-select:none",
                "direction:rtl",
            ),
            ("text-decoration:underline;line-clamp:2", "user-select:text"),
            ("filter:opacity(.5);position:relative", "font-size:larger"),
        ] {
            check_facts(html, body, doctype);
        }
    }
}

#[test]
fn folded_cursor_adds_no_cascade_builds() {
    let doc = crate::values::DocumentValues::detached(Default::default());
    let html = doc.initial_style();
    let body = doc.initial_style();
    for folded in [
        Folded {
            html: true,
            body: false,
        },
        Folded {
            html: true,
            body: true,
        },
        Folded {
            html: false,
            body: true,
        },
    ] {
        doc.traversal.cascade_builds.set(0);
        baseline(folded, &html, &body, doc.values());
        let expected = doc.traversal.cascade_builds.replace(0);
        assert_eq!(expected, usize::from(folded.body));
        parent(folded, &html, &body, doc.values());
        assert_eq!(
            doc.traversal.cascade_builds.get(),
            expected,
            "body={}",
            folded.body
        );
    }
}
