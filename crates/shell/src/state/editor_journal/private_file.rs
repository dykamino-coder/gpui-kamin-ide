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
    // Protected DACL, no inherited entries. OW means the file owner.
    let acl: Vec<_> = "D:P(A;;FA;;;OW)".encode_utf16().chain([0]).collect();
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
