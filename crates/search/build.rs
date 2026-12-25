//! Windows resources of the file search: name, version and icon. A program
//! without them looks to an antivirus, and to a person in the task manager,
//! like a file of unknown origin (INC-2026-0213).

#![allow(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "Cargo build script emits directives and build diagnostics"
)]

fn main() {
    #[cfg(windows)]
    {
        let icon = "../shell/assets/app/kaminide-search.ico";
        println!("cargo:rerun-if-changed=build.rs");
        println!("cargo:rerun-if-changed={icon}");
        let mut res = winres::WindowsResource::new();
        res.set_icon(icon);
        res.set("FileDescription", "KaminIDE file search");
        res.set("ProductName", "KaminIDE");
        res.set("CompanyName", "KaminIDE");
        res.set("LegalCopyright", "KaminIDE");
        res.set(
            "Comments",
            "https://github.com/dykamino-coder/gpui-kamin-ide",
        );
        res.set("OriginalFilename", "kamin-search.exe");
        res.compile().expect("Windows resources");
    }
}
