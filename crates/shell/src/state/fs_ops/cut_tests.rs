//! Inject mutations at the copy/cleanup boundary without requiring a second drive.
use std::{io, path::Path};
fn recycle(p: &Path) -> io::Result<()> {
    fs::rename(p, p.with_file_name("bin"))
}
fn cross_volume(src: &Path, dst: &Path, copied: impl FnOnce()) -> io::Result<()> {
    super::cross_volume(src, dst, copied, recycle)
}

#[cfg(windows)]
#[path = "cut_races.rs"]
mod races;
#[cfg(windows)]
pub(super) use races::exchange;
use std::{fs, path::PathBuf};

fn fixture(name: &str) -> (PathBuf, PathBuf) {
    let root = crate::test_temp::dir(name);
    let src = root.join("from");
    fs::create_dir_all(&src).unwrap();
    (src, root.join("to"))
}

#[test]
fn cross_volume_retains_new_and_modified_entries() {
    let (src, dst) = fixture("cut-change");
    fs::write(src.join("changed"), "original").unwrap();
    fs::write(src.join("same"), "same").unwrap();
    let result = cross_volume(&src, &dst, || {
        fs::write(src.join("changed"), "revision").unwrap();
        fs::write(src.join("new"), "new").unwrap();
    });
    assert_eq!(fs::read(src.join("changed")).unwrap(), b"revision");
    assert_eq!(fs::read(src.join("new")).unwrap(), b"new");
    assert!(src.join("same").exists());
    assert_eq!(fs::read(dst.join("same")).unwrap(), b"same");
    assert_eq!(fs::read(dst.join("changed")).unwrap(), b"original");
    assert!(result.unwrap_err().to_string().contains("kept"));
}

#[test]
fn cross_volume_retains_source_if_copy_disappears() {
    let (src, dst) = fixture("cut-lost-copy");
    fs::write(src.join("keep"), "keep").unwrap();
    let result = cross_volume(&src, &dst, || fs::remove_file(dst.join("keep")).unwrap());
    assert_eq!(fs::read(src.join("keep")).unwrap(), b"keep");
    assert!(result.is_err());
}

#[test]
fn cross_volume_preserves_links() {
    let (src, dst) = fixture("cut-link");
    let external = src.with_file_name("external");
    fs::create_dir(&external).unwrap();
    fs::write(external.join("outside"), "safe").unwrap();
    let link = src.join("link");
    #[cfg(windows)]
    assert!(
        std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&link)
            .arg(&external)
            .status()
            .unwrap()
            .success()
    );
    #[cfg(unix)]
    std::os::unix::fs::symlink(&external, &link).unwrap();
    let target = fs::read_link(&link).unwrap();
    cross_volume(&src, &dst, || {}).unwrap();
    assert_eq!(fs::read_link(dst.join("link")).unwrap(), target);
    assert_eq!(fs::read(external.join("outside")).unwrap(), b"safe");
    assert!(!src.exists());
}

#[test]
fn cross_volume_keeps_replaced_subtrees() {
    let (src, dst) = fixture("cut-swapped");
    let sub = src.join("sub");
    fs::create_dir(&sub).unwrap();
    fs::write(sub.join("item"), "initial").unwrap();
    let result = cross_volume(&src, &dst, || {
        fs::rename(&sub, src.join("other")).unwrap();
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join("item"), "changed").unwrap();
    });
    assert!(result.is_err());
    assert_eq!(fs::read(sub.join("item")).unwrap(), b"changed");
    assert_eq!(fs::read(src.join("other/item")).unwrap(), b"initial");
    assert_eq!(fs::read(dst.join("sub/item")).unwrap(), b"initial");
}

#[test]
fn cross_volume_normal_move_removes_only_the_source() {
    let (src, dst) = fixture("cut-folder");
    fs::create_dir(src.join("sub")).unwrap();
    fs::write(src.join("sub/original"), "abc").unwrap();
    cross_volume(&src, &dst, || {}).unwrap();
    assert_eq!(fs::read(dst.join("sub/original")).unwrap(), b"abc");
    assert!(!src.exists());
}

#[test]
fn cross_volume_new_child_blocks_empty_directory_removal() {
    let (src, dst) = fixture("cut-added");
    let result = cross_volume(&src, &dst, || fs::write(src.join("new"), "new").unwrap());
    assert!(result.is_err());
    assert_eq!(fs::read(src.join("new")).unwrap(), b"new");
    assert!(dst.is_dir());
}

#[cfg(windows)]
#[test]
fn cut_review_readonly_entries() {
    let (src, dst) = fixture("readonly-cut");
    fs::create_dir(src.join("sub")).unwrap();
    for name in ["root", "sub/child"] {
        let path = src.join(name);
        fs::write(&path, "data").unwrap();
        let mut permissions = path.metadata().unwrap().permissions();
        permissions.set_readonly(true);
        fs::set_permissions(&path, permissions).unwrap();
    }
    cross_volume(&src, &dst, || {}).unwrap();
    assert!(!src.exists());
    for name in ["root", "sub/child"] {
        let path = dst.join(name);
        assert_eq!(fs::read(&path).unwrap(), b"data");
        assert!(path.metadata().unwrap().permissions().readonly());
    }
}

#[cfg(windows)]
#[test]
fn cut_review_copy_with_writer() {
    use std::os::windows::fs::OpenOptionsExt;
    let (src, dst) = fixture("shared-copy");
    fs::create_dir(&dst).unwrap();
    let log = src.join("active.log");
    fs::write(&log, "line").unwrap();
    let _writer = fs::File::options()
        .write(true)
        .share_mode(7)
        .open(&log)
        .unwrap();
    let pasted = super::fs_paste(log.to_str().unwrap(), dst.to_str().unwrap(), false).unwrap();
    assert_eq!(fs::read(&pasted.path).unwrap(), b"line");
}

#[test]
fn cut_integrity_hard_link_siblings() {
    let (src, dst) = fixture("cut-links");
    fs::write(src.join("a"), "original").unwrap();
    fs::hard_link(src.join("a"), src.join("b")).unwrap();
    cross_volume(&src, &dst, || {}).unwrap();
    assert!(!src.exists());
    for f in ["a", "b"] {
        assert_eq!(fs::read(dst.join(f)).unwrap(), b"original");
    }
}

#[cfg(windows)]
#[test]
fn cut_integrity_directory_stream() {
    let (src, dst) = fixture("cut-ads");
    let stream = src.with_file_name("from:notes");
    fs::write(&stream, "notes").unwrap();
    fs::write(src.join("file"), "payload").unwrap();
    cross_volume(&src, &dst, || {}).unwrap();
    assert_eq!(fs::read(src.with_file_name("bin:notes")).unwrap(), b"notes");
    assert_eq!(fs::read(dst.join("file")).unwrap(), b"payload");
}

#[cfg(windows)]
#[test]
fn cut_integrity_file_stream() {
    let (src, dst) = fixture("cut-file-stream");
    fs::write(src.join("item"), "item").unwrap();
    fs::write(src.join("item:notes"), "notes").unwrap();
    cross_volume(&src, &dst, || {}).unwrap();
    assert_eq!(
        fs::read(src.with_file_name("bin/item:notes")).unwrap(),
        b"notes"
    );
    assert!(!src.exists());
}

#[test]
fn cut_integrity_restored_time_is_not_proof_of_equal_bytes() {
    let (src, dst) = fixture("cut-time");
    fs::write(src.join("item"), "AAAA").unwrap();
    let result = cross_volume(&src, &dst, || {
        let path = dst.join("item");
        let time = path.metadata().unwrap().modified().unwrap();
        fs::write(&path, "BBBB").unwrap();
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    });
    assert!(result.is_err());
    assert_eq!(fs::read(src.join("item")).unwrap(), b"AAAA");
    assert_eq!(fs::read(dst.join("item")).unwrap(), b"BBBB");
}

#[test]
fn cross_volume_refused_bin_keeps_both() {
    let (src, dst) = fixture("no-bin");
    fs::write(src.join("file"), "data").unwrap();
    let err = super::cross_volume(
        &src,
        &dst,
        || {},
        |_| Err(io::ErrorKind::Unsupported.into()),
    )
    .unwrap_err();
    assert_eq!(
        err.to_string(),
        "Copied. The original was kept because it cannot be moved to the Recycle Bin."
    );
    for p in [src, dst] {
        assert_eq!(fs::read(p.join("file")).unwrap(), b"data");
    }
}
