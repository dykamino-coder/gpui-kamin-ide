//! Windows resources of the command runner: name, version and icon. A program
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
        println!("cargo:rerun-if-changed=build.rs");
        println!("cargo:rerun-if-changed=jobrun.rc");
        println!("cargo:rerun-if-changed=jobrun.manifest");
        println!("cargo:rerun-if-changed=../shell/assets/app/kaminide-runner.ico");
        // No time of the build in the file: the same source gives the same file.
        println!("cargo:rustc-link-arg-bins=/Brepro");
        let version = env!("CARGO_PKG_VERSION");
        let resources = std::fs::read_to_string("jobrun.rc").expect("jobrun.rc");
        assert!(
            resources.contains(&format!("\"FileVersion\", \"{version}\"")),
            "jobrun.rc must name version {version}"
        );
        let mut res = winres::WindowsResource::new();
        res.set_resource_file("jobrun.rc");
        res.compile().expect("Windows resources");
    }
}
