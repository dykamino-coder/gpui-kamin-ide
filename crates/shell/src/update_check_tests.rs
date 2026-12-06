use super::*;
use serde_json::json;

fn release(tag: &str, draft: bool, prerelease: bool, installer: bool) -> Value {
    let ver = tag.trim_start_matches(TAG_PREFIX);
    let mut assets = vec![json!({
        "name": format!("KaminIDE_{ver}_provenance.json"),
        "browser_download_url": format!("https://x/{tag}/prov.json"),
    })];
    if installer {
        assets.push(json!({
            "name": format!("KaminIDE_{ver}_x64-setup.exe"),
            "browser_download_url": format!("https://x/{tag}/setup.exe"),
        }));
    }
    json!({"tag_name": tag, "draft": draft, "prerelease": prerelease, "assets": assets})
}

/// The list GitHub returned on 06.12 (newest first, plus the rolling tag).
fn published() -> Value {
    json!([
        release("kaminide-v1.0.155", false, false, true),
        release("kaminide-v1.0.154", false, false, true),
        release("kaminide-latest", false, false, true),
        release("kaminide-v1.0.153", false, false, true),
    ])
}

#[test]
fn a_published_newer_release_is_offered() {
    let info = newest_release(&published(), "1.0.154").unwrap();
    assert_eq!(info.version, "1.0.155");
    assert_eq!(info.url, "https://x/kaminide-v1.0.155/setup.exe");
    assert!(newest_release(&published(), "1.0.155").is_none());
}

#[test]
fn drafts_prereleases_foreign_tags_and_releases_without_installer_are_skipped() {
    let list = json!([
        release("kaminide-v1.0.159", true, false, true),
        release("kaminide-v1.0.158", false, true, true),
        release("kaminide-v1.0.157", false, false, false),
        release("bridge-v9.9.9", false, false, true),
        release("kaminide-v1.0.156-rc1", false, false, true),
        release("kaminide-v1.0.155", false, false, true),
    ]);
    assert_eq!(newest_release(&list, "1.0.154").unwrap().version, "1.0.155");
}

#[test]
fn the_newest_wins_regardless_of_list_order_and_numeric_comparison() {
    let list = json!([
        release("kaminide-v1.0.99", false, false, true),
        release("kaminide-v1.0.100", false, false, true),
    ]);
    assert_eq!(newest_release(&list, "1.0.98").unwrap().version, "1.0.100");
}

#[test]
fn the_check_runs_off_the_caller_thread_and_ignores_repeat_clicks() {
    let (tx, rx) = smol::channel::unbounded();
    let (seen_tx, seen_rx) = std::sync::mpsc::channel();
    let caller = std::thread::current().id();
    let started = std::time::Instant::now();
    assert!(start_with(tx.clone(), move || {
        std::thread::sleep(Duration::from_millis(300));
        let _ = seen_tx.send(std::thread::current().id());
        Outcome::UpToDate
    }));
    // Returns at once; the slow work is still running.
    assert!(started.elapsed() < Duration::from_millis(100));
    assert!(is_checking());
    assert!(!start_with(tx, || Outcome::UpToDate));
    let worker = seen_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_ne!(worker, caller);
    let event = smol::block_on(rx.recv()).unwrap();
    assert!(matches!(event, ShellEvent::Toast(t) if t.message == "You are up to date"));
    assert!(!is_checking());
}
