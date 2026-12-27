//! All recycling is a rename inside this test directory.
use super::{Path, fixture, fs, recycle};
use std::{
    io::{Read, Write},
    os::windows::fs::OpenOptionsExt,
};
thread_local! {static SWAP:std::cell::Cell<bool>=const{std::cell::Cell::new(false)};}
pub(in super::super) fn exchange(path: &Path) {
    if SWAP.replace(false) {
        let parked = path.with_file_name("parked");
        if fs::rename(path, &parked).is_ok() {
            if parked.is_dir() {
                fs::create_dir(path).unwrap();
            } else {
                fs::write(path, "unrelated").unwrap();
            }
        }
    }
}

fn junction(link: &Path, target: &Path) {
    assert!(
        std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn exchanged_stage_never_publishes_a_stranger() {
    try_exchange(false);
}
#[test]
fn exchanged_directory_never_becomes_a_junction() {
    try_exchange(true);
}
fn try_exchange(folder: bool) {
    let (root, dst) = fixture(if folder { "dir-swap" } else { "stage-swap" });
    let src = root.join("child");
    if folder {
        junction(&src, &dst.with_file_name("outside"));
    } else {
        fs::write(&src, "original").unwrap();
    }
    SWAP.set(true);
    super::cross_volume(&src, &dst, || {}).unwrap();
    assert!(!SWAP.get());
    assert!(!dst.with_file_name("parked").exists());
    assert!(src.with_file_name("bin").symlink_metadata().is_ok());
}

#[test]
fn junction_ads_survives_in_bin() {
    let (src, dst) = fixture("junction-stream");
    let outside = src.with_file_name("outside");
    fs::create_dir(&outside).unwrap();
    junction(&src.join("link"), &outside);
    let mut options = fs::File::options();
    options.custom_flags(0x02200000);
    options
        .write(true)
        .create_new(true)
        .open(src.join("link:notes"))
        .unwrap()
        .write_all(b"only notes")
        .unwrap();
    super::cross_volume(&src, &dst, || {}).unwrap();
    let mut bytes = Vec::new();
    options
        .write(false)
        .create_new(false)
        .read(true)
        .open(src.with_file_name("bin/link:notes"))
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    assert_eq!(bytes, b"only notes");
    assert!(!outside.with_file_name("outside:notes").exists());
}

#[test]
fn late_stream_changes_survive_in_bin() {
    let (src, dst) = fixture("late-stream");
    fs::write(src.join("item"), "primary").unwrap();
    fs::write(src.join("item:notes"), "original").unwrap();
    super::super::cross_volume(
        &src,
        &dst,
        || {},
        |p| {
            fs::write(p.join("item:notes"), "new")?;
            fs::write(p.with_file_name("from:extra"), "extra")?;
            fs::write(p.join("item:added"), "added")?;
            fs::write(dst.join("item:notes"), "changed")?;
            recycle(p)
        },
    )
    .unwrap();
    for (name, value) in [
        ("bin/item:notes", "new"),
        ("bin:extra", "extra"),
        ("bin/item:added", "added"),
        ("to/item:notes", "changed"),
    ] {
        assert_eq!(fs::read_to_string(src.with_file_name(name)).unwrap(), value);
    }
}

#[test]
fn read_failure_or_occupied_target_never_recycles() {
    let (src, dst) = fixture("cut-read");
    let file = src.join("item");
    fs::write(&file, "original").unwrap();
    let held = fs::File::options()
        .write(true)
        .share_mode(0)
        .open(&file)
        .unwrap();
    assert!(super::cross_volume(&file, &dst, || {}).is_err());
    drop(held);
    fs::write(&dst, "unrelated").unwrap();
    assert!(super::cross_volume(&file, &dst, || {}).is_err());
    assert_eq!(fs::read(&file).unwrap(), b"original");
    assert_eq!(fs::read(&dst).unwrap(), b"unrelated");
}
