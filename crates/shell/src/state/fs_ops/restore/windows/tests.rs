//! Локальные двойники записей корзины и отдельная проверка Shell по явному запросу.
use super::*;
use crate::state::fs_ops::restore_from_trash;
use std::fs;

fn sample(bin: &Path) -> Receipt {
    let info = metadata_path(bin).unwrap();
    fs::write(&info, "descriptor").unwrap();
    Receipt {
        bin: bin.into(),
        identity: disk_entry::info(&handle(bin, 0).unwrap()).unwrap(),
        metadata: disk_entry::info(&handle(&info, 0).unwrap()).unwrap(),
    }
}

#[test]
fn missing_or_reused_bin_entry_does_not_restore_another_version() {
    let dir = crate::test_temp::dir("bin-missing");
    fs::create_dir_all(&dir).unwrap();
    let bin = dir.join("$Rtest");
    let path = dir.join("config.json");
    fs::write(&bin, "first").unwrap();
    let receipt = sample(&bin);
    fs::rename(&bin, dir.join("gone")).unwrap();
    let attempt = || restore_from_trash(path.to_str().unwrap(), &receipt).unwrap_err();
    assert_eq!(attempt(), MISSING);
    fs::write(&bin, "other").unwrap();
    assert_eq!(attempt(), MISSING);
    assert_eq!(fs::read(bin).unwrap(), b"other");
    assert!(!path.exists());
    assert!(dir.join("$Itest").exists());
}

#[test]
fn collision_can_be_retried_and_a_changed_descriptor_is_not_removed() {
    let dir = crate::test_temp::dir("bin-retry");
    fs::create_dir_all(&dir).unwrap();
    let path = dir.join("config.json");
    let bin = dir.join("$Rtest");
    let info = dir.join("$Itest");
    fs::write(&bin, "first").unwrap();
    let receipt = sample(&bin);
    let attempt = || restore_from_trash(path.to_str().unwrap(), &receipt);
    fs::write(&path, "other").unwrap();
    assert!(attempt().unwrap_err().contains("already exists"));
    // Даже если имя заняли уже после проверки, Windows не перезапишет файл.
    assert!(restore(&path, &receipt).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"other");
    fs::remove_file(&path).unwrap();
    fs::rename(&info, dir.join("original")).unwrap();
    fs::write(&info, "other").unwrap();
    assert_eq!(attempt().unwrap_err(), MISSING);
    assert_eq!(fs::read(&info).unwrap(), b"other");
    fs::remove_file(&info).unwrap();
    fs::rename(dir.join("original"), &info).unwrap();
    attempt().unwrap();
    assert_eq!(fs::read(path).unwrap(), b"first");
    assert!(!info.exists());
}

#[test]
#[ignore = "Uses the Windows Recycle Bin. Run only with a private test folder on a local drive."]
fn shell_recycles_two_versions_of_one_path() {
    let root = crate::test_temp::dir("exact-bin");
    fs::create_dir_all(&root).unwrap();
    for folder in [false, true] {
        let path = root.join(if folder { "folder" } else { "config.json" });
        let data = if folder {
            path.join("config.json")
        } else {
            path.clone()
        };
        let delete = |value: &str| {
            if folder {
                fs::create_dir(&path).unwrap();
            }
            fs::write(&data, value).unwrap();
            let FsUndo::Delete(_, receipt) = recycle(&path).unwrap() else {
                panic!("No matching receipt for {}", path.display())
            };
            receipt
        };
        let first = delete("first");
        let second = delete("second");
        for (receipt, expected) in [(first, "first"), (second, "second")] {
            restore_from_trash(path.to_str().unwrap(), &receipt).unwrap();
            assert_eq!(fs::read_to_string(&data).unwrap(), expected);
            assert!(!receipt.bin.exists());
            assert!(!metadata_path(&receipt.bin).unwrap().exists());
            fs::rename(&path, path.with_extension(expected)).unwrap();
        }
    }
}
