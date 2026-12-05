//! Cold HTML belongs to installed contents, including transitive dependencies.
use super::*;

#[test]
fn host_audit_h44_same_path_replacement_never_executes_old_html() {
    let root = std::env::temp_dir().join(format!("kamin-h44-{}", std::process::id()));
    let install = root.join("extension");
    std::fs::create_dir_all(install.join("node_modules/shared")).unwrap();
    std::fs::write(install.join("package.json"), "{}").unwrap();
    let dependency = install.join("node_modules/shared/index.js");
    std::fs::write(&dependency, "version-one").unwrap();
    assert_eq!(
        installation::identity(&install).unwrap(),
        "68678915e29a7047a893105c47d6765d7470088c1a3c8ef5e75dd8eb90364e57"
    );
    let provider = install.to_str().unwrap();
    let cache = || HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: root.join("cache"),
    };
    let live = cache();
    let mut stamp = live.begin("h44/view", provider, "one").unwrap();
    stamp.revision = 1;
    assert!(live.accept("h44/view", &stamp, "v1 executable", || {}));
    live.save("h44/view", &stamp, "v1 executable").unwrap();
    let cold = cache();
    let stamp = cold.cold("h44/view", provider).unwrap();
    let (tx, rx) = smol::channel::unbounded();
    cold.load("h44/view", &stamp, &tx).unwrap();
    assert!(
        rx.try_recv().is_ok(),
        "identical installation lost its saved page"
    );
    std::fs::write(&dependency, "version-two").unwrap();
    let replaced = cache();
    let stamp = replaced.cold("h44/view", provider).unwrap();
    replaced.load("h44/view", &stamp, &tx).unwrap();
    assert!(
        rx.try_recv().is_err(),
        "new installation executed old disk HTML"
    );
    let next = live.begin("h44/view", provider, "two").unwrap();
    assert!(
        !live.publish_resident("h44/view", &next, &tx),
        "new code reused old resident HTML"
    );
    let accepted = Stamp {
        revision: 1,
        ..next
    };
    assert!(live.accept("h44/view", &accepted, "v2 executable", || {}));
    live.save("h44/view", &accepted, "v2 executable").unwrap();
    let fresh = cache();
    let stamp = fresh.cold("h44/view", provider).unwrap();
    fresh.load("h44/view", &stamp, &tx).unwrap();
    assert!(
        matches!(rx.try_recv().unwrap(), ShellEvent::Term(TermEvent::WebviewHtml(_, html)) if html.ends_with("v2 executable"))
    );
}

#[test]
fn host_audit_h44_incomplete_snapshot_never_borrows_unverified_legacy_html() {
    let root = std::env::temp_dir().join(format!("kamin-h44-incomplete-{}", std::process::id()));
    let install = root.join("extension");
    std::fs::create_dir_all(&install).unwrap();
    std::fs::write(install.join("package.json"), "{}").unwrap();
    let identity = installation::identity(&install).unwrap();
    let cache = HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: root.join("cache"),
    };
    let id = "h44-incomplete";
    let stamp = cache.cold(id, install.to_str().unwrap()).unwrap();
    let path = cache.path(id, &stamp.provider);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let legacy = cache.root.join("webview-html").join(format!("{id}.html"));
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    std::fs::write(&legacy, "unverified legacy executable").unwrap();
    let (tx, rx) = smol::channel::unbounded();
    for snapshot in [
        serde_json::json!({"installation":identity}),
        serde_json::json!({"installation":identity,"html":17}),
        serde_json::json!({"html":"unverified"}),
    ] {
        std::fs::write(&path, snapshot.to_string()).unwrap();
        cache.load(id, &stamp, &tx).unwrap();
        assert!(
            rx.try_recv().is_err(),
            "incomplete snapshot executed a different page"
        );
    }
}

#[test]
fn host_audit_h44_cold_cache_miss_never_inventories_absent_provider() {
    let root = std::env::temp_dir().join(format!("kamin-h44-miss-{}", std::process::id()));
    let cache = HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: root.join("cache"),
    };
    let stamp = cache
        .cold("missing-view", root.join("not-installed").to_str().unwrap())
        .unwrap();
    let (tx, rx) = smol::channel::unbounded();
    // identity(not-installed) errors: a miss must return before that traversal.
    cache.load("missing-view", &stamp, &tx).unwrap();
    assert!(rx.try_recv().is_err());
}
