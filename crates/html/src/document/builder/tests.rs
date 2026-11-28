//! Document configuration is retained across independent builds and updates.
use super::*;
use std::rc::Rc;

fn same(a: &Document, b: &Document) {
    assert_eq!(a.base_url, b.base_url);
    assert_eq!(a.xml, b.xml);
    assert_eq!(a.salt(), b.salt());
    assert_eq!(a.is_print(), b.is_print());
    assert_eq!(
        super::super::test_tree::tree(a),
        super::super::test_tree::tree(b)
    );
}

#[test]
fn builder_selects_source_format_and_medium() {
    let html = "<p>x</p>";
    let screen = Document::builder(html, "").build().unwrap();
    assert!(screen.base_url.is_none());
    assert!(!screen.xml && !screen.is_print());
    for print in [false, true] {
        for path in [Path::new("source.html"), Path::new("source.SVG")] {
            let doc = Document::builder(html, "")
                .path(path)
                .print(print)
                .build()
                .unwrap();
            assert_eq!(doc.is_print(), print);
            assert_eq!(doc.xml, path.extension().unwrap() == "SVG");
            assert_eq!(
                doc.base_url,
                Url::from_file_path(std::path::absolute(path).unwrap()).ok()
            );
        }
    }
    let base = Document::builder(html, "")
        .base_uri("file:///tests/source.html")
        .build()
        .unwrap();
    assert_eq!(base.base_url, Url::parse("file:///tests/source.html").ok());
    assert!(!base.xml && !base.is_print());
    let invalid = Document::builder(html, "")
        .base_uri("invalid url")
        .build()
        .unwrap();
    assert!(invalid.base_url.is_none());
    assert!(!invalid.xml && !invalid.is_print());
}

#[test]
fn reusable_builder_keeps_independent_documents_and_update_options() {
    let html = "<svg xmlns='http://www.w3.org/2000/svg'><g/></svg>";
    let mut builder = Document::builder(html, "");
    builder.path(Path::new("source.SVG")).print(true);
    let mut a = builder.build().unwrap();
    let b = builder.build().unwrap();
    same(&a, &b);
    assert!(!Rc::ptr_eq(&a.state, &b.state));
    assert!(a.xml && a.is_print());
    let new = "<svg xmlns='http://www.w3.org/2000/svg'><metadata/></svg>";
    assert!(a.update(new, "").unwrap().changed());
    same(
        &a,
        &Document::builder(new, "")
            .path(Path::new("source.SVG"))
            .print(true)
            .build()
            .unwrap(),
    );
    builder.base_uri("invalid url");
    let html_doc = builder.build().unwrap();
    assert!(!html_doc.xml);
    assert!(html_doc.base_url.is_none());
    assert!(html_doc.is_print());
}

#[test]
fn preferred_scheme_controls_the_initial_cascade_and_survives_updates() {
    let html = "<style>p{color:red}@media(prefers-color-scheme:dark){p{color:blue}}</style><p>x";
    let build = |dark| {
        Document::builder(html, "")
            .preferred_dark(dark)
            .build()
            .unwrap()
    };
    let light = build(false);
    let mut dark = build(true);
    assert!(!light.state.media().dark);
    assert!(dark.state.media().dark);
    assert_ne!(
        super::super::test_tree::tree(&light),
        super::super::test_tree::tree(&dark)
    );
    dark.update(&html.replace("<p>x", "<p>y"), "").unwrap();
    assert!(dark.state.media().dark);
    let fresh = Document::builder(&html.replace("<p>x", "<p>y"), "")
        .preferred_dark(true)
        .build()
        .unwrap();
    same(&dark, &fresh);
}
