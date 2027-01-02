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
fn embedded_changes_reach_the_root_without_polling_static_documents() {
    let root = DocumentValues::detached(Default::default());
    let child = DocumentValues::detached(Default::default());
    let grandchild = DocumentValues::detached(Default::default());
    child.observe_child(grandchild.clone());
    root.observe_child(child);
    root.track_child_inputs();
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
