//! Совместимость owner-qualified кэша и упорядоченное удаление снимков.
use super::*;
use serde_json::Value;

fn cache(label: &str) -> Arc<HtmlCache> {
    Arc::new(HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: std::env::temp_dir().join(format!("kamin-{label}-{}", std::process::id())),
    })
}

#[test]
fn host_audit_cache_survives_application_version_changes() {
    let cache = cache("migration");
    let install = cache.root.join("extension");
    std::fs::create_dir_all(&install).unwrap();
    std::fs::write(install.join("package.json"), "{}").unwrap();
    let (id, provider) = ("upgrade/view", install.to_str().unwrap());
    let mut stamp = cache.begin(id, provider, "before-host-upgrade").unwrap();
    stamp.revision = 1;
    cache.accept(id, &stamp, "before upgrade", || {});
    cache.save(id, &stamp, "before upgrade").unwrap();
    let reopened = HtmlCache {
        current: Mutex::default(),
        latest: Mutex::default(),
        recent: Mutex::default(),
        root: cache.root.clone(),
    };
    let cold = reopened.cold(id, provider).unwrap();
    let (tx, rx) = smol::channel::unbounded();
    reopened.load(id, &cold, &tx).unwrap();
    assert!(
        matches!(rx.try_recv(), Ok(ShellEvent::Term(TermEvent::WebviewHtml(_, html))) if html.ends_with("before upgrade")),
        "upgrade lost owner-qualified HTML"
    );
    assert!(
        cache
            .path(id, provider)
            .starts_with(cache.root.join("webview-html-v3")),
        "application version still participates in the cache key"
    );
}

#[test]
fn host_audit_forget_orders_disk_deletion_before_reinstall_load() {
    let cache = cache("forget-disk");
    let (id, provider) = ("reinstall/view", "installed/owner");
    let mut stamp = cache.begin(id, provider, "old").unwrap();
    stamp.revision = 1;
    cache.accept(id, &stamp, "uninstalled document", || {});
    cache.save(id, &stamp, "uninstalled document").unwrap();
    let jobs = start_worker(cache.clone());
    let (entered, waiting) = mpsc::channel();
    let (resume, paused) = mpsc::channel();
    jobs.send(Job::Pause(entered, paused)).unwrap();
    waiting.recv().unwrap();
    jobs.send(Job::Save(id.into())).unwrap();
    assert!(cache.forget(id, provider, || jobs.forget(id, provider)));
    let cold = cache.cold(id, provider).unwrap();
    let (tx, rx) = smol::channel::unbounded();
    jobs.send(Job::Load(id.into(), cold, tx)).unwrap();
    let (done, completed) = mpsc::channel();
    let (finish, blocked) = mpsc::channel();
    jobs.send(Job::Pause(done, blocked)).unwrap();
    resume.send(()).unwrap();
    completed
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap();
    finish.send(()).unwrap();
    assert!(
        rx.try_recv().is_err(),
        "reinstall resurrected uninstalled HTML"
    );
    assert!(
        !cache.path(id, provider).exists(),
        "forget left a disk snapshot"
    );
    jobs.shutdown();
}

#[test]
fn host_audit_unverified_legacy_document_is_retained_without_execution() {
    let cache = cache("legacy-main");
    let (id, provider) = ("upgrade.form", "installed/owner");
    let legacy = cache.root.join("webview-html").join(format!("{id}.html"));
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    // Реальный shim origin/main 8d00166e: main писал его вместе с HTML.
    let legacy_html = concat!(
        "<script>(function(){var s=window.__kaminInitialState;var V=\"upgrade.form\";",
        "function P(o){o.__view=V;var s=JSON.stringify(o);",
        "fetch('/__ipc',{method:'POST',body:s})}",
        "var api={postMessage:function(m){P({__kaminWebview:true,msg:m})},",
        "getState:function(){return s},",
        "setState:function(v){s=v;P({__kaminState:true,state:v});return v}};",
        "window.acquireVsCodeApi=function(){return api};",
        "var q=[],ready=document.readyState!=='loading';",
        "function D(m){window.dispatchEvent(new MessageEvent('message',{data:m}))}",
        "if(!ready){document.addEventListener('DOMContentLoaded',function(){",
        "ready=true;for(var j=0;j<q.length;j++)D(q[j]);q.length=0})}",
        "window.__kaminDeliver=function(b){for(var i=0;i<b.length;i++){",
        "if(ready){D(b[i])}else{q.push(b[i])}}};",
        "window.__kaminPull=function(){window.__kaminChain=(window.__kaminChain||",
        "Promise.resolve()).then(function(){return fetch('/__pull/'+V)",
        ".then(function(r){return r.json()}).then(function(b){if(b.length){window.__kaminDeliver(b)}})",
        ".catch(function(){})})};",
        "})();</script>",
        "<form>saved in main</form>"
    );
    std::fs::write(&legacy, legacy_html).unwrap();
    let cold = cache
        .begin_installation(id, provider, "new-installation", Some("verified-new-code"))
        .unwrap();
    let (tx, rx) = smol::channel::unbounded();
    cache.load(id, &cold, &tx).unwrap();
    assert!(
        rx.try_recv().is_err(),
        "unknown installed code executed a legacy page"
    );
    assert!(!cache.path(id, provider).exists());
    assert_eq!(
        std::fs::read_to_string(&legacy).unwrap(),
        legacy_html,
        "unverifiable saved data must remain untouched"
    );
}

#[test]
fn host_audit_forget_removes_known_files_despite_compatibility_scan_failure() {
    let cache = cache("forget-scan-error");
    let (id, provider) = ("unregistered", "installed/owner");
    let path = cache.path(id, provider);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "old").unwrap();
    std::fs::write(cache.root.join("webview-html-v2"), "not a directory").unwrap();
    assert!(cache.delete_snapshot(id, provider).is_err());
    assert!(
        !path.exists(),
        "scan error prevented deletion of the known v3 document"
    );
}

#[test]
fn host_audit_shutdown_joins_pending_write_and_retries_disk_failure() {
    let cache = cache("shutdown-retry");
    std::fs::create_dir_all(&cache.root).unwrap();
    let blocked = cache.root.join("webview-html-v3");
    std::fs::write(&blocked, "temporary disk failure").unwrap();
    let (id, provider) = ("flush", "installed/owner");
    let mut stamp = cache.begin(id, provider, "document").unwrap();
    stamp.revision = 1;
    cache.accept(id, &stamp, "last visible document", || {});
    let jobs = start_worker(cache.clone());
    jobs.send(Job::Save(id.into())).unwrap();
    let repair = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(450));
        std::fs::remove_file(blocked).unwrap();
    });
    jobs.shutdown();
    repair.join().unwrap();
    let text = std::fs::read_to_string(cache.path(id, provider)).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap()["html"],
        "last visible document"
    );
}
