//! What the removal left, for the person to see.

/// Только для показа оставшихся имён. Решения об удалении уже приняты.
pub fn show_remaining(
    dir: &std::path::Path,
    me: &std::path::Path,
    silent: bool,
) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        let names = crate::preserve::remaining(dir, me)?;
        if silent {
            crate::steps::klog(&format!("Kept after uninstall: {}", names.join(", ")));
            return Ok(());
        }
        if !names.is_empty() {
            use windows::{
                Win32::UI::WindowsAndMessaging::{MB_OK, MessageBoxW},
                core::{HSTRING, w},
            };
            let msg = format!(
                "KaminADE removed. Kept files in {}:\n{}",
                dir.display(),
                names.join("\n")
            );
            // SAFETY: both strings live until the dialog closes.
            unsafe {
                let _ = MessageBoxW(None, &HSTRING::from(msg), w!("KaminADE"), MB_OK);
            }
        }
    }
    Ok(())
}
