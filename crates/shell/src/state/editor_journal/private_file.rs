//! Write recovery text only to an exclusively created owner-private file.
use std::{
    fs::{self, File},
    io::{self, Write},
    path::Path,
};

pub(super) fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let stage = path.with_extension("staging");
    let mut file = create(&stage)?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&stage, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&stage);
    }
    result
}

#[cfg(unix)]
pub(crate) fn create(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    File::options()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)
}

#[cfg(windows)]
pub(crate) fn create(path: &Path) -> io::Result<File> {
    use std::{
        ffi::c_void,
        os::windows::{ffi::OsStrExt, io::FromRawHandle},
        ptr,
    };
    #[repr(C)]
    struct SecurityAttributes {
        length: u32,
        descriptor: *mut c_void,
        inherit: i32,
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
            text: *const u16,
            revision: u32,
            descriptor: *mut *mut c_void,
            size: *mut u32,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateFileW(
            path: *const u16,
            access: u32,
            sharing: u32,
            security: *const SecurityAttributes,
            creation: u32,
            flags: u32,
            template: *mut c_void,
        ) -> *mut c_void;
        fn LocalFree(ptr: *mut c_void) -> *mut c_void;
    }
    let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    // Protected DACL, no inherited entries.
    let acl = format!("D:P(A;;FA;;;{})", account()?);
    let acl: Vec<_> = acl.encode_utf16().chain([0]).collect();
    let mut security = SecurityAttributes {
        length: size_of::<SecurityAttributes>() as u32,
        descriptor: ptr::null_mut(),
        inherit: 0,
    };
    // SAFETY: both strings are terminated, the descriptor lives through CreateFileW,
    // and only a successful, newly owned handle is transferred to File.
    unsafe {
        if ConvertStringSecurityDescriptorToSecurityDescriptorW(
            acl.as_ptr(),
            1,
            &mut security.descriptor,
            ptr::null_mut(),
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        let handle = CreateFileW(
            name.as_ptr(),
            0x40000000,
            0,
            &security,
            1,
            0x80,
            ptr::null_mut(),
        );
        let error = io::Error::last_os_error();
        LocalFree(security.descriptor);
        if handle as isize == -1 {
            Err(error)
        } else {
            Ok(File::from_raw_handle(handle))
        }
    }
}

/// The person's account. Not the owner of the file: with the rights of an
/// administrator that is the group, and the next usual start of the program
/// could not open its own file.
#[cfg(windows)]
fn account() -> io::Result<String> {
    use windows::Win32::Foundation::{HANDLE, HLOCAL, LocalFree};
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows::core::{Owned, PWSTR};
    // Room for the structure and the longest SID behind it, aligned for both.
    let mut user = [0u64; 16];
    let mut size = 0;
    let mut text = PWSTR::null();
    // SAFETY: the token is closed by its owner, the SID points into `user`, and the
    // text is copied before it is freed.
    unsafe {
        let mut token = Owned::new(HANDLE::default());
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut *token)?;
        GetTokenInformation(
            *token,
            TokenUser,
            Some(user.as_mut_ptr().cast()),
            size_of_val(&user) as u32,
            &mut size,
        )?;
        let sid = (*user.as_ptr().cast::<TOKEN_USER>()).User.Sid;
        ConvertSidToStringSidW(sid, &mut text)?;
        let account = text.to_string();
        LocalFree(Some(HLOCAL(text.0.cast())));
        account.map_err(io::Error::other)
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// Also when the tests run with the rights of an administrator.
    #[test]
    fn a_private_file_belongs_to_the_account_and_to_nobody_else() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("private.json");
        replace(&path, b"text").unwrap();
        let icacls = |args: &[&str]| {
            let out = std::process::Command::new("icacls")
                .arg(&path)
                .args(args)
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        let mine = icacls(&["/findsid", &format!("*{}", account().unwrap())]);
        assert!(mine.contains("private.json"), "{mine}");
        assert_eq!(icacls(&[]).matches(":(").count(), 1, "one right only");
        assert_eq!(fs::read(&path).unwrap(), b"text");
    }
}
