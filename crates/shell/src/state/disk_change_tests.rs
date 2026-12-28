//! Which of the changes on disk the shell reads again.
use super::*;
use crate::events::{EdEvent, TreeEvent};
use crate::fs_watch::DiskChanges;
use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use std::time::{Duration, Instant};

/// What the shell reads again after `changes`: open files, then folders.
/// It waits for `count` of them, and then for one that must not come.
fn read_again(
    changes: &[(&str, bool)],
    count: usize,
    cx: &mut TestAppContext,
) -> (Vec<String>, Vec<String>) {
    let cx = window(cx);
    let (tx, rx) = smol::channel::unbounded();
    let root = cx.update(|_, cx| cx.new(|cx| RootView::initial_state(tx, cx)));
    let at = |name: &str| format!(r"C:\no such project\{name}");
    let (clean, mut edited) = (
        tab(&at(r"src\Main.rs"), "", cx),
        tab(&at("edited.rs"), "", cx),
    );
    edited.dirty = true;
    let changes = DiskChanges::from_list(r"C:\no such project", changes);
    root.update(cx, |r, cx| {
        r.workspace = Some(r"C:\no such project".into());
        r.ed.editor_tabs = vec![clean, edited];
        r.tree_mut(cx, |tree| {
            tree.expanded.insert(r"C:\no such project".into());
            tree.expanded.insert(at("src"));
            tree.cache.insert(at("closed"), Vec::new());
        });
        while rx.try_recv().is_ok() {}
        let event = ShellEvent::Tree(TreeEvent::DiskChanged(changes.into()));
        assert!(!r.apply(event, cx), "nothing on the screen changed yet");
    });
    let (mut files, mut folders) = (Vec::new(), Vec::new());
    // The lists come from threads of their own.
    let started = Instant::now();
    let mut quiet_since = None;
    while quiet_since.is_none_or(|at: Instant| at.elapsed() < Duration::from_millis(300)) {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "{files:?} {folders:?}"
        );
        match rx.try_recv() {
            Ok(ShellEvent::Ed(EdEvent::FilesChanged(paths))) => files.extend(paths),
            Ok(ShellEvent::Tree(TreeEvent::DirListing(dir, _))) => folders.push(dir),
            Ok(_) => {}
            Err(_) => std::thread::sleep(Duration::from_millis(5)),
        }
        if quiet_since.is_none() && files.len() + folders.len() >= count {
            quiet_since = Some(Instant::now());
        }
    }
    folders.sort();
    (files, folders)
}

#[gpui::test]
fn a_build_reads_nothing_again(cx: &mut TestAppContext) {
    let build = [(r"target\debug\a.o", true), (r"target\debug", false)];
    assert_eq!(read_again(&build, 0, cx), (vec![], vec![]));
}

#[gpui::test]
fn an_edit_reads_the_file_and_no_folder(cx: &mut TestAppContext) {
    let edit = [(r"SRC\main.rs", false), ("edited.rs", false)];
    let file = r"C:\no such project\src\Main.rs".to_owned();
    assert_eq!(read_again(&edit, 1, cx), (vec![file], vec![]));
}

#[gpui::test]
fn a_new_name_reads_its_folder_also_when_it_is_closed(cx: &mut TestAppContext) {
    let new = [(r"src\new.rs", true), (r"closed\new.rs", true)];
    let folders = ["closed", "src"].map(|name| format!(r"C:\no such project\{name}"));
    assert_eq!(read_again(&new, 2, cx), (vec![], folders.into()));
}

#[gpui::test]
fn a_folder_put_in_place_reads_all_that_is_known_in_it(cx: &mut TestAppContext) {
    let project = r"C:\no such project".to_owned();
    let (file, folder) = (format!(r"{project}\src\Main.rs"), format!(r"{project}\src"));
    assert_eq!(
        read_again(&[("src", true)], 3, cx),
        (vec![file], vec![project, folder])
    );
}
