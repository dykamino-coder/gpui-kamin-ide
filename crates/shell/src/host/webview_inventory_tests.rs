//! Malformed manifests cannot permanently claim the legacy cache inventory.
use super::*;

#[test]
fn host_audit_r8_b2_malformed_view_containers_do_not_freeze_legacy_inventory() {
    let root = std::env::temp_dir().join(format!("kamin-r8-manifest-{}", std::process::id()));
    let extension = root.join("extensions/owner");
    std::fs::create_dir_all(&extension).unwrap();
    for views in [
        serde_json::json!({"tools":{}}),
        serde_json::json!([]),
        serde_json::json!({"tools":[{"type":"webview"}]}),
    ] {
        std::fs::write(
            extension.join("package.json"),
            serde_json::json!({
                "publisher":"r8","name":"owner","contributes":{"views":views}
            })
            .to_string(),
        )
        .unwrap();
        assert!(owners(&[root.join("extensions")], &root).1.is_none());
    }
    std::fs::write(extension.join("package.json"), serde_json::json!({
        "publisher":"r8","name":"owner","contributes":{"views":{"tools":[{"type":"webview","id":"fixed"}]}}
    }).to_string()).unwrap();
    assert!(
        owners(&[root.join("extensions")], &root)
            .1
            .unwrap()
            .contains_key("fixed")
    );
}

#[test]
fn host_audit_cold_inventory_excludes_disabled_and_ambiguous_owners() {
    let root = std::env::temp_dir().join(format!("kamin-inventory-{}", std::process::id()));
    for (dir, name, view) in [
        ("a", "enabled", "form"),
        ("b", "disabled", "disabled"),
        ("c", "duplicate", "ambiguous"),
        ("d", "duplicate2", "ambiguous"),
    ] {
        let path = root.join("extensions").join(dir);
        std::fs::create_dir_all(&path).unwrap();
        std::fs::write(path.join("package.json"), serde_json::json!({"publisher":"test","name":name,"contributes":{"views":{"sidebar":[{"id":view,"type":"webview"}]}}}).to_string()).unwrap();
    }
    std::fs::write(
        root.join("global-state.json"),
        r#"{"byExt":{"kaminide.core":{"disabledExtensions":["test.disabled"]}}}"#,
    )
    .unwrap();
    assert_eq!(
        owners(&[root.join("extensions")], &root).0,
        HashMap::from([(
            "form".into(),
            (
                "test.enabled".into(),
                root.join("extensions")
                    .join("a")
                    .to_string_lossy()
                    .into_owned()
            )
        )])
    );
    for invalid in [
        "{",
        r#"{"byExt":null}"#,
        r#"{"byExt":{"kaminide.core":null}}"#,
        r#"{"byExt":{"kaminide.core":{"disabledExtensions":null}}}"#,
        r#"{"byExt":"invalid"}"#,
        r#"{"byExt":{"kaminide.core":{"disabledExtensions":"unknown"}}}"#,
    ] {
        std::fs::write(root.join("global-state.json"), invalid).unwrap();
        assert!(
            owners(&[root.join("extensions")], &root).0.is_empty(),
            "untrusted disabled inventory enabled cold HTML"
        );
    }
}

#[test]
fn host_audit_r7_7_b4_a_manifest_of_the_wrong_shape_keeps_the_legacy_inventory_open() {
    let root = std::env::temp_dir().join(format!("kamin-r77-manifest-{}", std::process::id()));
    let extension = root.join("extensions/owner");
    std::fs::create_dir_all(&extension).unwrap();
    for manifest in [
        serde_json::json!([]),
        serde_json::json!("owner"),
        serde_json::json!({
            "publisher":"r77","name":"owner",
            "contributes":{"views":{"tools":[{"type":5,"id":"form"}]}}
        }),
        serde_json::json!({"publisher":"r77","name":"owner","contributes":[]}),
    ] {
        std::fs::write(extension.join("package.json"), manifest.to_string()).unwrap();
        assert!(
            owners(&[root.join("extensions")], &root).1.is_none(),
            "a broken manifest pinned an inventory without its views: {manifest}"
        );
    }
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn window_scope_is_read_from_the_owner_manifest_only_for_declared_views() {
    let root = std::env::temp_dir().join(format!("kamin-window-scope-{}", std::process::id()));
    let extension = root.join("extensions/owner");
    std::fs::create_dir_all(&extension).unwrap();
    std::fs::write(
        extension.join("package.json"),
        serde_json::json!({"publisher":"w","name":"owner","contributes":{"views":{
            "a":[{"id":"chat","type":"webview","kaminScope":"window"}],
            "b":[{"id":"form","type":"webview"},{"id":"odd","type":"webview","kaminScope":"folder"}]
        }}})
        .to_string(),
    )
    .unwrap();
    let (active, _) = owners(&[root.join("extensions")], &root);
    assert_eq!(window_scoped(&active), HashSet::from(["chat".to_owned()]));
    let _ = std::fs::remove_dir_all(&root);
}
