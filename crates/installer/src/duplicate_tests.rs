//! What an update leaves on the disk beside the installed files.
use super::*;

const NAME: &str = "node/runtime.dll";

#[test]
fn an_unlisted_file_equal_to_the_new_one_is_not_kept_twice() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let first = install(&fresh(dir), &[NAME], false);
    // Without the record of the earlier version nothing on the disk is known to be ours.
    fs::remove_file(dir.join(LIST)).unwrap();
    let again = install(&fresh(dir), &[NAME], false);
    assert_eq!(again.files, first.files);
    assert!(!dir.join("replaced-files").exists());
}

#[test]
fn copies_of_installed_files_leave_the_rescue_folder() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let old = install(&fresh(dir), &[NAME], false);
    for generation in ["1.1.8", "1.1.9"] {
        let copy = dir.join("replaced-files").join(generation).join(NAME);
        fs::create_dir_all(copy.parent().unwrap()).unwrap();
        fs::write(copy, "installed").unwrap();
    }
    install(&old, &[NAME], false);
    assert!(!dir.join("replaced-files").exists());
}

#[test]
fn a_rescued_file_that_differs_stays() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let old = install(&fresh(dir), &[NAME, "version.txt"], false);
    let kept = dir.join("replaced-files").join("1.1.8");
    fs::create_dir_all(kept.join("node")).unwrap();
    fs::write(kept.join(NAME), "my build").unwrap();
    fs::write(kept.join("my.txt"), "installed").unwrap();
    fs::write(kept.join("version.txt"), "installed").unwrap();
    install(&old, &[NAME, "version.txt"], false);
    assert_eq!(fs::read(kept.join(NAME)).unwrap(), b"my build");
    assert_eq!(fs::read(kept.join("my.txt")).unwrap(), b"installed");
    assert!(!kept.join("version.txt").exists());
}
