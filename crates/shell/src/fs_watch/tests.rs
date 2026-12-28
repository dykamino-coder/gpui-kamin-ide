//! On a real folder: what reaches the state.

use super::*;
use std::fs;

fn heard(
    rx: &smol::channel::Receiver<ShellEvent>,
    wait: Duration,
) -> Vec<std::sync::Arc<DiskChanges>> {
    let end = Instant::now() + wait;
    let mut all = Vec::new();
    while Instant::now() < end {
        match rx.try_recv() {
            Ok(ShellEvent::Tree(TreeEvent::DiskChanged(changes))) => all.push(changes),
            Ok(_) => {}
            Err(_) => std::thread::sleep(Duration::from_millis(5)),
        }
    }
    all
}

#[test]
fn the_project_is_followed_through_edits_a_build_and_a_rename() {
    let dir = crate::test_temp::dir("fs-watch");
    let (root, moved) = (dir.join("project"), dir.join("moved"));
    fs::create_dir_all(root.join("src")).unwrap();
    fs::create_dir_all(root.join("out")).unwrap();
    let path = |name: &str| root.join(name).display().to_string();
    let (tx, rx) = smol::channel::unbounded();
    watch(Some(root.display().to_string()), tx.clone());
    // The state reads once more when the watch has begun.
    let begun = heard(&rx, Duration::from_millis(900));
    assert!(begun.iter().any(|c| c.listing(&path("src"))));

    fs::write(path("src\\a.rs"), "x").unwrap();
    let new = heard(&rx, Duration::from_millis(900));
    assert!(
        new.iter()
            .any(|c| c.listing(&path("src")) && c.file(&path("src\\a.rs")))
    );
    assert!(!new.iter().any(|c| c.listing(&root.display().to_string())));

    fs::write(path("src\\a.rs"), "longer").unwrap();
    let edited = heard(&rx, Duration::from_millis(900));
    assert!(edited.iter().any(|c| c.file(&path("src\\a.rs"))));
    assert!(!edited.iter().any(|c| c.listing(&path("src"))));

    for i in 0..2000 {
        fs::write(path(&format!("out\\{i}.o")), "x").unwrap();
    }
    let built = heard(&rx, Duration::from_millis(1500));
    assert!(built.iter().any(|c| c.listing(&path("out"))));
    assert!(
        !built
            .iter()
            .any(|c| c.file(&path("src\\a.rs")) || c.listing(&path("src")))
    );

    fs::rename(&root, &moved).unwrap();
    fs::rename(&moved, &root).unwrap();
    let back = heard(&rx, Duration::from_millis(900));
    assert!(back.iter().any(|c| c.listing(&path("src"))));

    watch(None, tx);
    fs::write(path("src\\b.rs"), "x").unwrap();
    assert!(heard(&rx, Duration::from_millis(600)).is_empty());
    fs::remove_dir_all(dir).unwrap();
}
