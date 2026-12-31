//! KaminIDE patch: the clipboard belongs to the person at the machine.
//!
//! Each window station has a clipboard of its own. A test that needs one runs in a
//! child process on a station made for it; anywhere else a test build refuses to
//! open the clipboard.

use std::process::Command;
use windows::Win32::{
    Foundation::{GENERIC_ALL, HANDLE},
    System::StationsAndDesktops::*,
};
use windows::core::{HSTRING, PCWSTR, w};

/// `CWF_CREATE_ONLY`: never join a station that exists.
const CREATE_ONLY: u32 = 1;
const CHILD: &str = "GPUI_TEST_CLIPBOARD_CHILD";
const PREFIX: &str = "GpuiClipboardTest-";
const DONE: &str = "done on a private window station";

/// Runs `body` of the test `name` (its full path) with a clipboard of its own.
pub(crate) fn with_private_clipboard(name: &str, body: impl FnOnce()) {
    if std::env::var_os(CHILD).is_some() {
        enter();
        body();
        println!("{DONE}");
        return;
    }
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture"])
        .env(CHILD, "1")
        .output()
        .unwrap();
    assert!(
        out.status.success() && String::from_utf8_lossy(&out.stdout).contains(DONE),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

fn enter() {
    let name = HSTRING::from(format!("{PREFIX}{}", std::process::id()));
    // SAFETY: the names outlive the calls. The child keeps both handles until it exits.
    unsafe {
        let station = CreateWindowStationW(&name, CREATE_ONLY, GENERIC_ALL.0, None).unwrap();
        SetProcessWindowStation(station).unwrap();
        let desktop = CreateDesktopW(
            w!("Clipboard"),
            PCWSTR::null(),
            None,
            DESKTOP_CONTROL_FLAGS(0),
            GENERIC_ALL.0,
            None,
        )
        .unwrap();
        SetThreadDesktop(desktop).unwrap();
    }
    assert_private();
}

/// Called before each opening of the clipboard in a test build.
pub(super) fn assert_private() {
    let mut name = [0u16; 128];
    // SAFETY: the handle of the own station is borrowed, the length is in bytes.
    unsafe {
        let station = GetProcessWindowStation().unwrap();
        GetUserObjectInformationW(
            HANDLE(station.0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            None,
        )
        .unwrap();
    }
    let end = name.iter().position(|c| *c == 0).unwrap();
    let name = String::from_utf16_lossy(&name[..end]);
    assert!(
        name.starts_with(PREFIX),
        "a test would open the clipboard of the person at the machine (station {name}): \
         use with_private_clipboard"
    );
}

#[test]
#[should_panic(expected = "the clipboard of the person at the machine")]
fn a_test_cannot_open_the_clipboard_of_the_machine() {
    super::read_from_clipboard();
}
