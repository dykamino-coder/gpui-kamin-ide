//! Who may publish a page, and the order of the work on the forms of the views.
use super::*;
use crate::host::webview_owner::ViewOwnerKey;
use std::time::Duration;

pub(super) fn pages(label: &str) -> Arc<Pages> {
    Arc::new(Pages::new(crate::test_temp::dir(&format!("kamin-{label}"))))
}
fn key(extension: &str) -> String {
    ViewOwnerKey(
        extension.into(),
        format!("/{extension}"),
        "form".into(),
        Some("A".into()),
    )
    .storage()
}
pub(super) fn pause(jobs: &Queue) -> (mpsc::Receiver<()>, mpsc::Sender<()>) {
    let (entered, wait) = mpsc::channel();
    let (resume, paused) = mpsc::channel();
    jobs.send(Job::Pause(entered, paused)).unwrap();
    (wait, resume)
}
fn saved_form(pages: &Pages, id: &str) -> std::path::PathBuf {
    let path = state_path(&pages.root, id);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "{}").unwrap();
    path
}

pub(crate) fn verify_page_revisions() {
    let pages = pages("page-revisions");
    let id = "hidden/view";
    let first = pages.begin(id, "extension/a", "first").unwrap();
    let at = |revision, stamp: &Stamp| Stamp {
        revision,
        ..stamp.clone()
    };
    assert!(pages.accept(id, &at(1, &first), || {}));
    assert!(pages.accept(id, &at(2, &first), || {}));
    assert!(pages.begin(id, "extension/a", "first").is_none());
    assert!(!pages.accept(id, &at(1, &first), || panic!("stale revision")));
    let next = pages.begin(id, "extension/a", "next").unwrap();
    assert!(!pages.accept(id, &at(3, &first), || panic!("old generation")));
    assert!(pages.accept(id, &at(1, &next), || {}));
    assert!(pages.begin(id, "extension/b", "next").is_some());
    assert!(!pages.accept(id, &at(2, &next), || panic!("another provider")));
}

#[test]
fn host_audit_forget_is_owner_scoped() {
    let pages = pages("forget");
    let id = "cold/view";
    assert!(pages.expect(id, "installed/owner"));
    assert!(!pages.forget(id, "foreign/owner", || panic!("foreign owner")));
    let live = pages.begin(id, "installed/owner", "live").unwrap();
    assert!(!pages.expect(id, "outdated/inventory"));
    assert_eq!(pages.current.lock().unwrap().get(id), Some(&live));
    let mut resolution = super::super::view_resolution::ViewResolution::default();
    resolution.accept_html(id, "page");
    assert!(pages.forget(id, "installed/owner", || resolution.forget(id)));
    assert!(!resolution.is_requested(id));
    assert!(resolution.accept_html(id, "page"), "a forgotten page stays");
    assert!(pages.current.lock().unwrap().is_empty());
    assert!(super::super::webview_state::bootstrap(id).is_empty());
}

#[test]
fn stored_pages_of_earlier_versions_are_removed_and_forms_stay() {
    let pages = pages("stored-pages");
    let data = pages.root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let form = saved_form(&pages, "view");
    let stored = ["webview-html/form.html", "webview-html-v4/61/snapshot.json"]
        .map(|file| pages.root.join(file));
    for path in &stored {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "page").unwrap();
    }
    let claim = data.join("webview-html-legacy-views.json");
    std::fs::write(&claim, "{}").unwrap();
    for _ in 0..2 {
        drop_stored_pages(&data, &pages.root);
    }
    assert!(stored.iter().chain([&claim]).all(|path| !path.exists()));
    assert!(form.is_file());
}

#[test]
fn host_audit_failed_removal_does_not_block_another_owner() {
    let pages = pages("independent");
    let (x, y) = (key("X"), key("Y"));
    // A directory in the place of the file cannot be removed as a file.
    let blocked = state_path(&pages.root, &x);
    std::fs::create_dir_all(&blocked).unwrap();
    let other = saved_form(&pages, &y);
    let jobs = start_worker(pages);
    let (_, resume) = pause(&jobs);
    jobs.forget(&x);
    jobs.forget(&y);
    let (done, finish) = pause(&jobs);
    resume.send(()).unwrap();
    done.recv_timeout(Duration::from_secs(3)).unwrap();
    let removed = !other.exists();
    std::fs::remove_dir(blocked).unwrap();
    finish.send(()).unwrap();
    jobs.shutdown();
    assert!(removed, "a failure of X held the independent Y");
}

#[test]
fn host_audit_uninstall_same_id_keeps_the_form_of_another_owner() {
    let pages = pages("owner-barrier");
    let (x, y) = (saved_form(&pages, &key("X")), saved_form(&pages, &key("Y")));
    let jobs = start_worker(pages);
    jobs.send(Job::ForgetOwner(ViewOwnerKey::parse(&key("Y")).unwrap()))
        .unwrap();
    jobs.shutdown();
    assert!(x.is_file());
    assert!(!y.exists(), "uninstall left the form of its own view");
}

#[test]
fn host_audit_shutdown_retries_a_failed_removal() {
    let pages = pages("shutdown-retry");
    let path = state_path(&pages.root, "flush");
    std::fs::create_dir_all(&path).unwrap();
    let jobs = start_worker(pages);
    jobs.forget("flush");
    let blocked = path.clone();
    let repair = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(450));
        std::fs::remove_dir(&blocked).unwrap();
        std::fs::write(&blocked, "{}").unwrap();
    });
    jobs.shutdown();
    repair.join().unwrap();
    assert!(!path.exists(), "shutdown gave up on the removal");
}
