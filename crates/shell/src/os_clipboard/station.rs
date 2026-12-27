//! Exercise CF_HDROP only in a disposable child station, never on the user's desktop.
use super::*;
use std::{ffi::c_void, process::Command};
use windows::Win32::System::Ole::CF_UNICODETEXT;

type Object = *mut c_void;
const GENERIC_ALL: u32 = 0x10000000;
const CREATE_ONLY: u32 = 1;
const UOI_NAME: i32 = 2;

#[link(name = "user32")]
unsafe extern "system" {
    fn CreateWindowStationW(name: *const u16, flags: u32, access: u32, attrs: Object) -> Object;
    fn SetProcessWindowStation(station: Object) -> i32;
    fn GetProcessWindowStation() -> Object;
    fn CreateDesktopW(
        name: *const u16,
        device: *const u16,
        mode: Object,
        flags: u32,
        access: u32,
        attrs: Object,
    ) -> Object;
    fn SetThreadDesktop(desktop: Object) -> i32;
    fn GetUserObjectInformationW(
        object: Object,
        index: i32,
        info: Object,
        len: u32,
        needed: *mut u32,
    ) -> i32;
}

fn assert_private(name: &str) {
    let mut buf = [0u16; 128];
    let mut used = 0;
    // SAFETY: process station is a borrowed handle, length is in bytes.
    let ok = unsafe {
        GetUserObjectInformationW(
            GetProcessWindowStation(),
            UOI_NAME,
            buf.as_mut_ptr().cast(),
            std::mem::size_of_val(&buf) as u32,
            &mut used,
        )
    };
    assert_ne!(ok, 0, "{}", std::io::Error::last_os_error());
    let end = buf.iter().position(|c| *c == 0).unwrap();
    let current = String::from_utf16(&buf[..end]).unwrap();
    assert!(!current.eq_ignore_ascii_case("WinSta0"));
    assert_eq!(current, name);
}

fn enter_station() -> String {
    let name = format!("KaminCut-{}", std::process::id());
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let null = std::ptr::null_mut();
    // SAFETY: terminated names live across each call. CREATE_ONLY forbids joining
    // an existing station. The child keeps both handles until it exits.
    unsafe {
        let station = CreateWindowStationW(wide(&name).as_ptr(), CREATE_ONLY, GENERIC_ALL, null);
        assert!(!station.is_null(), "{}", std::io::Error::last_os_error());
        assert_ne!(
            SetProcessWindowStation(station),
            0,
            "{}",
            std::io::Error::last_os_error()
        );
        let desktop = CreateDesktopW(
            wide("ClipboardTest").as_ptr(),
            std::ptr::null(),
            null,
            0,
            GENERIC_ALL,
            null,
        );
        assert!(!desktop.is_null(), "{}", std::io::Error::last_os_error());
        assert_ne!(
            SetThreadDesktop(desktop),
            0,
            "{}",
            std::io::Error::last_os_error()
        );
    }
    assert_private(&name);
    name
}

fn write_text(station: &str) {
    assert_private(station);
    let mem = Memory::new(4).unwrap();
    // SAFETY: moveable memory contains a terminated UTF-16 string.
    unsafe {
        let ptr = GlobalLock(mem.0).cast::<u16>();
        assert!(!ptr.is_null());
        ptr.write(b'x' as u16);
        ptr.add(1).write(0);
        SetLastError(ERROR_SUCCESS);
        if GlobalUnlock(mem.0).is_err() {
            assert_eq!(GetLastError(), ERROR_SUCCESS)
        }
        let _guard = Clipboard::open().unwrap();
        EmptyClipboard().unwrap();
        SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(mem.0.0))).unwrap();
        mem.transfer();
    }
}

#[test]
fn isolated_cut() {
    const CHILD: &str = "KAMIN_TEST_CUT_CHILD";
    const PASS: &str = "verified private station clipboard";
    if crate::environment::var_os(CHILD).is_none() {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "os_clipboard::station::isolated_cut",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let start = std::time::Instant::now();
        while child.try_wait().unwrap().is_none() {
            if start.elapsed() > std::time::Duration::from_secs(45) {
                let _ = child.kill();
                panic!("private clipboard worker timed out");
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        let out = child.wait_with_output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(String::from_utf8_lossy(&out.stdout).contains(PASS));
        return;
    }
    let station = enter_station();
    let paths = vec![r"C:\mock\a.txt".to_string(), r"C:\mock\b.txt".to_string()];
    let cut = || {
        assert_private(&station);
        Some((write_files(&paths).unwrap(), paths.clone()))
    };
    let mut intent = cut();
    let (generation, files) = snapshot();
    assert_eq!(generation, intent.as_ref().unwrap().0);
    assert_eq!(files, paths);
    assert!(consume_cut(&mut intent, generation, &files));
    let mut intent = cut();
    write_text(&station);
    let (generation, files) = snapshot();
    assert!(files.is_empty());
    assert!(!consume_cut(&mut intent, generation, &files));
    let mut intent = cut();
    write_files(&paths).unwrap();
    let (generation, files) = snapshot();
    assert_eq!(files, paths);
    assert_ne!(generation, intent.as_ref().unwrap().0);
    assert!(!consume_cut(&mut intent, generation, &files));
    println!("{PASS}");
}
