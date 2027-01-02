//! Child inputs discovered before and after the root starts observing.

use super::DocumentValues;

#[test]
fn deferred_embeddings_join_the_current_layout_and_report_later_changes() {
    let root = DocumentValues::detached(Default::default());
    let child = DocumentValues::detached(Default::default());
    let nested = DocumentValues::detached(Default::default());
    root.track_child_inputs();
    let before = root.layout_generation();
    root.observe_child(child.clone());
    child.observe_child(nested.clone());
    assert_eq!(root.layout_generation(), before);
    nested.font_registry_changed();
    let fonts = root.layout_generation();
    assert_ne!(fonts, before);
    child.images.borrow_mut().begin_generation();
    assert_ne!(root.layout_generation(), fonts);
}

#[test]
fn a_late_childs_file_is_polled_on_replay() {
    use crate::resources::images::tests_support::{TempDir, png_sized};
    let mut dir = TempDir::new("late-embedding");
    let path = dir.write("icon.png", &png_sized(4, 4, [255, 0, 0, 255]));
    let url = url::Url::from_file_path(path).unwrap();
    let root = DocumentValues::detached(Default::default());
    let child = DocumentValues::detached(Default::default());
    root.track_child_inputs();
    assert!(
        child
            .images
            .borrow_mut()
            .resolve_image(url.as_str(), Default::default())
            .is_some()
    );
    root.observe_child(child);
    root.seal_child_inputs();
    let before = root.layout_generation();
    assert!(root.resources_unchanged());
    dir.write("icon.png", &png_sized(8, 6, [0, 255, 0, 255]));
    assert!(!root.resources_unchanged());
    assert_ne!(root.layout_generation(), before);
}

#[test]
fn registration_after_paint_revokes_the_published_frame() {
    let root = DocumentValues::detached(Default::default());
    let child = DocumentValues::detached(Default::default());
    root.track_child_inputs();
    root.observe_child(child.clone());
    root.seal_child_inputs();
    let before = root.layout_generation();
    child.observe_child(DocumentValues::detached(Default::default()));
    assert_ne!(root.layout_generation(), before);
}

#[test]
fn embedded_changes_reach_the_root_without_polling_static_documents() {
    let root = DocumentValues::detached(Default::default());
    let child = DocumentValues::detached(Default::default());
    let grandchild = DocumentValues::detached(Default::default());
    child.observe_child(grandchild.clone());
    root.observe_child(child);
    root.track_child_inputs();
    root.seal_child_inputs();
    let before = root.layout_generation();
    {
        let _borrow = grandchild.images.borrow_mut();
        assert!(root.resources_unchanged());
        assert_eq!(root.layout_generation(), before);
    }
    grandchild.font_registry_changed();
    let fonts = root.layout_generation();
    assert_ne!(fonts, before);
    grandchild.images.borrow_mut().begin_generation();
    assert_ne!(root.layout_generation(), fonts);
}
