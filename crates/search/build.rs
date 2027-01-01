//! Windows resources of the file search: name, version and icon. A program
//! without them looks to an antivirus, and to a person in the task manager,
//! like a file of unknown origin (INC-2026-0213).

#![allow(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "Cargo build script emits directives and build diagnostics"
)]

#[cfg(windows)]
#[path = "../windows_resources.rs"]
mod windows_resources;

fn main() {
    #[cfg(windows)]
    windows_resources::set(
        "../shell/assets/app/kaminide-search.ico",
        "KaminADE file search",
        Some("kamin-search.exe"),
    );
}
