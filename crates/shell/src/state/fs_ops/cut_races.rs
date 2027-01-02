//! All recycling is a rename inside this test directory.
use super::{Path, fixture, fs, recycle};
use std::{
    io::{Read, Write},
    os::windows::fs::OpenOptionsExt,
};

#[test]
fn interrupted_copy_does_not_publish_a_partial_directory() {
    let (src, dst) = fixture("partial-folder");
    let file = src.join("locked");
    fs::write(&file, "keep").unwrap();
    let held = fs::File::options()
        .read(true)
        .share_mode(0)
        .open(&file)
        .unwrap();
    assert!(super::cross_volume(&src, &dst, || {}).is_err());
    drop(held);
    assert_eq!(fs::read(file).unwrap(), b"keep");
    assert!(!dst.exists());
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

#[test]
fn cross_volume_cut_carries_named_stream_and_hidden_attribute() {
    use std::os::windows::fs::MetadataExt;
    use windows::{
        Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, SetFileAttributesW},
        core::HSTRING,
    };
    let (src, dst) = fixture("hidden-stream");
    let file = src.join("download");
    fs::write(&file, "content").unwrap();
    let mark = b"[ZoneTransfer]\r\nZoneId=3\r\n";
    fs::write(src.join("download:Zone.Identifier"), mark).unwrap();
    // SAFETY: the temporary path is valid throughout the synchronous call.
    unsafe { SetFileAttributesW(&HSTRING::from(file.as_path()), FILE_ATTRIBUTE_HIDDEN) }.unwrap();
    super::cross_volume(&src, &dst, || {}).unwrap();
    let attr = dst.join("download").metadata().unwrap().file_attributes();
    let ads = fs::read(dst.join("download:Zone.Identifier")).ok();
    assert_eq!(
        (attr & FILE_ATTRIBUTE_HIDDEN.0, ads),
        (FILE_ATTRIBUTE_HIDDEN.0, Some(mark.to_vec()))
    );
}
