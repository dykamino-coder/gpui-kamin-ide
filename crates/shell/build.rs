//! Сборка таблиц ассетов: список SVG-иконок собирается ИЗ ПАПКИ, а не руками.
//!
//! `include_bytes!` требует литеральный путь, поэтому таблицу «путь → байты»
//! генерируем сюда, в `OUT_DIR`, и подключаем одним `include!`. Раньше те же
//! 620 записей лежали сгенерированным `.rs` на 2.5 тысячи строк и ломали
//! правило «файл ≤250 строк» без всякой пользы.

#![allow(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "Cargo build script emits directives and build diagnostics"
)]
#![allow(
    clippy::disallowed_methods,
    reason = "process entry point reads OS and tool configuration from the environment"
)]

use std::fmt::Write as _;
use std::path::Path;

fn main() {
    let mut out = String::from("// СГЕНЕРИРОВАНО build.rs — не редактировать.\n");
    table(&mut out, "CAT_ICONS", "icons/cat");
    table(&mut out, "UI_ICONS", "icons/ui");
    let dest = Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("cat_assets.rs");
    std::fs::write(&dest, out).expect("запись таблицы ассетов");

    // Ресурсы Windows: иконка и описание файла. Без них диспетчер задач
    // показывал пустой квадрат вместо иконки и голое имя exe вместо
    // «KaminIDE» (жалоба пользователя). Ресурс линкуется в ОБА бинарника
    // крейта — kaminide-web получает ту же иконку, что и главный.
    #[cfg(windows)]
    {
        println!("cargo:rerun-if-changed=assets/app/kaminide.ico");
        let mut res = winres::WindowsResource::new();
        res.set_icon("assets/app/kaminide.ico");
        res.set("FileDescription", "KaminADE");
        res.set("ProductName", "KaminADE");
        res.set("CompanyName", "KaminADE");
        res.set("LegalCopyright", "KaminADE");
        res.set(
            "Comments",
            "https://github.com/dykamino-coder/gpui-kamin-ide",
        );
        res.compile().expect("ресурсы Windows (иконка)");
    }
}

/// Все SVG папки `assets/<folder>`.
fn table(out: &mut String, name: &str, folder: &str) {
    let assets = Path::new("assets").join(folder);
    println!("cargo:rerun-if-changed={}", assets.display());
    let mut files: Vec<String> = std::fs::read_dir(&assets)
        .unwrap_or_else(|e| panic!("нет папки {}: {e}", assets.display()))
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|file| file.ends_with(".svg"))
        .collect();
    files.sort();
    let _ = writeln!(out, "pub const {name}: &[(&str, &[u8])] = &[");
    for file in &files {
        let path = std::fs::canonicalize(assets.join(file))
            .expect("канонический путь ассета")
            .display()
            .to_string();
        let path = path.trim_start_matches(r"\\?\");
        let _ = writeln!(
            out,
            "    (\"{folder}/{file}\", include_bytes!(r\"{path}\")),"
        );
    }
    out.push_str("];\n");
}
