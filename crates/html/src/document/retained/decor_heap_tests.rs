//! The decoration sources of kept paragraphs have owners of their own in the
//! memory report (`heap-report`): what a kept paragraph keeps for a paint-only
//! decoration change is seen apart, and it stays small per inline element.

use super::{page, settled, update};
use gpui::TestAppContext;

/// The bytes of the document's owners after a settled frame of `html`.
fn owners(cx: &mut TestAppContext, html: &str) -> std::collections::BTreeMap<String, u64> {
    let (view, vcx) = settled(cx, html, &html.replace("<p", "<p data-x"));
    update(&view, vcx, html);
    update(&view, vcx, html);
    vcx.update(|_, cx| {
        let mut ops = kamin_heap::Ops::default();
        view.read(cx).doc.heap_report(&mut ops);
        ops.report().entries().clone()
    })
}

#[gpui::test]
fn kept_paragraphs_report_their_decoration_sources_apart(cx: &mut TestAppContext) {
    let owners = owners(cx, &page("", "link text", ""));
    let at = |path: &str| owners.get(path).copied().unwrap_or(0);
    assert!(at("layout/paragraph-records") > 0, "{owners:?}");
    assert!(at("text/decor-sources") > 0, "{owners:?}");
    assert!(at("text/decor-pieces") > 0, "{owners:?}");
    // Twelve paragraphs, one link each: only the link's text style is kept
    // (the paragraph's own text is undecorated), and only what its
    // decorations read, not a copy of the box style (480 B a link before).
    let per_style = at("text/decor-styles") / 12;
    assert!(
        per_style > 0 && per_style <= 96,
        "{per_style} B per style: {owners:?}"
    );
}

#[gpui::test]
fn paragraphs_without_inline_elements_keep_no_decoration_source(cx: &mut TestAppContext) {
    let html = page("", "link text", "").replace("<a href", "<span hidden data-href");
    let owners = owners(cx, &html.replace("</a>", "</span>"));
    for path in [
        "text/decor-sources",
        "text/decor-pieces",
        "text/decor-styles",
    ] {
        assert_eq!(owners.get(path), None, "{path}: {owners:?}");
    }
}
