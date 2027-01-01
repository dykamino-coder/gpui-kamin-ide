//! The icon and the version fields of a program of KaminADE, for the build scripts.
//! Without them the task manager and Explorer show an empty square and the bare
//! name of the file, and an antivirus sees a file of unknown origin (INC-2026-0213).

/// `description` is what the task manager calls the program.
pub fn set(icon: &str, description: &str, file_name: Option<&str>) {
    println!("cargo:rerun-if-changed={icon}");
    let mut res = winres::WindowsResource::new();
    res.set_icon(icon);
    res.set("FileDescription", description);
    for field in ["ProductName", "CompanyName", "LegalCopyright"] {
        res.set(field, "KaminADE");
    }
    res.set(
        "Comments",
        "https://github.com/dykamino-coder/gpui-kamin-ide",
    );
    if let Some(name) = file_name {
        res.set("OriginalFilename", name);
    }
    res.compile().expect("Windows resources");
}
