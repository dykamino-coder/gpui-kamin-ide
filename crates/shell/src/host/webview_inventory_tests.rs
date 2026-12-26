//! Which extension owns a view, from the manifests alone.
use super::*;

#[test]
fn host_audit_cold_inventory_excludes_disabled_and_ambiguous_owners() {
    let root = crate::test_temp::dir("kamin-inventory");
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
        owners(&[root.join("extensions")], &root),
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
            owners(&[root.join("extensions")], &root).is_empty(),
            "an untrusted list of disabled extensions named owners"
        );
    }
}

#[test]
fn host_audit_a_manifest_of_the_wrong_shape_names_no_views() {
    let root = crate::test_temp::dir("kamin-r77-manifest");
    let extension = root.join("extensions/owner");
    std::fs::create_dir_all(&extension).unwrap();
    let manifest =
        |views| serde_json::json!({"publisher":"r8","name":"owner","contributes":{"views":views}});
    for broken in [
        manifest(serde_json::json!({"tools":{}})),
        manifest(serde_json::json!([])),
        manifest(serde_json::json!({"tools":[{"type":"webview"}]})),
        manifest(serde_json::json!({"tools":[{"type":5,"id":"form"}]})),
        serde_json::json!([]),
        serde_json::json!("owner"),
        serde_json::json!({"publisher":"r77","name":"owner","contributes":[]}),
    ] {
        std::fs::write(extension.join("package.json"), broken.to_string()).unwrap();
        assert!(
            owners(&[root.join("extensions")], &root).is_empty(),
            "{broken}"
        );
    }
    let good = manifest(serde_json::json!({"tools":[{"type":"webview","id":"fixed"}]}));
    std::fs::write(extension.join("package.json"), good.to_string()).unwrap();
    assert!(owners(&[root.join("extensions")], &root).contains_key("fixed"));
}

#[test]
fn window_scope_is_read_from_the_owner_manifest_only_for_declared_views() {
    let root = crate::test_temp::dir("kamin-window-scope");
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
    let active = owners(&[root.join("extensions")], &root);
    assert_eq!(window_scoped(&active), HashSet::from(["chat".to_owned()]));
    let _ = std::fs::remove_dir_all(&root);
}
