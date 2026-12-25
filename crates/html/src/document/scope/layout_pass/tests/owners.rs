//! Separate documents in one window keep independently owned publications.

use super::*;

#[gpui::test]
fn dropping_one_document_does_not_change_another_documents_fragments(cx: &mut TestAppContext) {
    let mut app = glyph_app(cx);
    let (page, vcx) =
        app.add_window_view(|_, _| Page::new("<p id='subject'>second document</p>", (400., 300.)));
    vcx.update(|window, cx| {
        page.update(cx, |page, cx| {
            let first = Document::builder("<p id='subject'>first document has other text</p>", "")
                .build_for_view(true)
                .unwrap();
            let place = ElementPlace::of_view(cx.entity_id());
            let a = first
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            let b = page
                .doc
                .ensure_layout_pass(&page.opts, &place, window, cx)
                .unwrap();
            assert!(!Rc::ptr_eq(&a, &b));
            assert!(
                a.fragments()
                    .iter()
                    .all(|fragment| b.bounds(fragment).is_none())
            );
            assert!(
                b.fragments()
                    .iter()
                    .all(|fragment| a.bounds(fragment).is_none())
            );
            let id = subject(&page.doc.nodes).unwrap();
            let rectangles = page.doc.node_geometry(id);
            assert!(!rectangles.is_empty());
            let weak = Rc::downgrade(&a);
            drop(a);
            drop(first);
            assert!(weak.upgrade().is_none());
            let before = gpui::layout_work();
            assert_eq!(page.doc.node_geometry(id), rectangles);
            assert!(Rc::ptr_eq(
                &b,
                &page
                    .doc
                    .ensure_layout_pass(&page.opts, &place, window, cx)
                    .unwrap()
            ));
            let work = gpui::layout_work().since(&before);
            assert_eq!(
                work.nodes_created + work.measures_performed + work.measures_probed + work.layouts,
                0
            );
        });
    });
}
