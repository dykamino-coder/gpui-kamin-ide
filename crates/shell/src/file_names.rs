//! Чистые функции про имена и пути файлов — без ввода-вывода и без состояния.
//!
//! Живут отдельно, потому что нужны ОБОИМ слоям: и состоянию (переименование,
//! удаление), и интерфейсу (контекст-меню подсвечивает недопустимое имя).
//! Раньше `ui` тянулся за ними в `state::fs_ops` — единственное место, где
//! интерфейс знал про внутренности состояния.

/// Зарезервированные имена устройств Windows (`isReservedName`
/// `utils/path.ts`): в корзину не уходят — только удаление навсегда.
pub fn is_reserved_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0')
}

/// Годится ли имя для файла или папки Windows.
pub(crate) fn file_name_error(name: &str) -> Option<&'static str> {
    let t = name.trim();
    if t.is_empty() {
        return Some("Name required");
    }
    if t.contains('/') || t.contains('\\') {
        return Some("Name cannot contain path separators");
    }
    if t == "." || t == ".." {
        return Some("Invalid name");
    }
    // С двоеточием Windows молча пишет в скрытый поток другого файла, точку в
    // конце отбрасывает. Имена устройств допустимы: их только удаляют мимо
    // корзины (`is_reserved_name`).
    if t.contains(|c: char| r#"<>:"|?*"#.contains(c) || c.is_control()) {
        return Some(r#"Name cannot contain < > : " | ? *"#);
    }
    if t.ends_with('.') {
        return Some("Name cannot end with a dot");
    }
    None
}

/// Нормализация пути для сравнения: слэши → \, убрать `\.\`, lowercase
/// (notify отдаёт пути с `\.\`-сегментом от watch-root «.»).
pub(crate) fn norm_path(s: &str) -> String {
    s.replace('/', "\\").replace("\\.\\", "\\").to_lowercase()
}

/// Сравнение путей без учёта регистра и вида слэшей: пути дерева строятся
/// из листингов хоста, пути табов редактора приходят из его ответов, и
/// регистр диска у них может отличаться — сравнение «как есть» рвало
/// выделение.
pub fn same_path(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    if a.is_ascii() && b.is_ascii() {
        return a.len() == b.len()
            && a.bytes().zip(b.bytes()).all(|(left, right)| {
                left.eq_ignore_ascii_case(&right)
                    || matches!((left, right), (b'/', b'\\') | (b'\\', b'/'))
            });
    }
    let norm = |s: &str| s.replace('/', "\\").to_lowercase();
    norm(a) == norm(b)
}

/// Абсолютный путь БЕЗ обращения к диску. `canonicalize` превращал сетевую
/// папку и подключённый диск в `\\?\UNC\…` (дерево не открывалось) и ждал
/// недоступный сервер в UI-потоке.
pub(crate) fn absolute(path: &str) -> String {
    let Ok(full) = std::path::absolute(path) else {
        return path.to_string();
    };
    // Разбор по частям снимает хвостовой разделитель, корень диска остаётся.
    let full: std::path::PathBuf = full.components().collect();
    let text = full.to_string_lossy();
    if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}");
    }
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

/// Только потомки каталога. Сохранённый путь с выходом через '..' пропускаем.
pub(crate) fn is_workspace_child(path: &str, root: &str) -> bool {
    use std::path::{Component, Path};

    Path::new(path).strip_prefix(root).is_ok_and(|rest| {
        !rest.as_os_str().is_empty() && rest.components().all(|c| matches!(c, Component::Normal(_)))
    })
}

/// Имя файла из пути (для тостов undo).
pub(crate) fn basename_of(p: &str) -> String {
    std::path::Path::new(p)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| p.to_string())
}

/// Имя для интерфейса: пути принимают оба разделителя.
pub fn base_name(path: &str) -> String {
    path.replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or(path)
        .to_string()
}

pub(crate) fn dir_name(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    normalized
        .rsplit_once('/')
        .map_or_else(String::new, |(dir, _)| dir.to_string())
}

/// Язык подсветки редактора по расширению файла (реестр gpui-component).
pub(crate) fn editor_lang(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "rs" => "rust",
        "ts" | "tsx" => "typescript",
        "js" | "jsx" | "mjs" | "cjs" => "javascript",
        "json" | "jsonc" => "json",
        "md" | "mdx" => "markdown",
        "go" => "go",
        "html" | "htm" => "html",
        "zig" => "zig",
        _ => "text",
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn displayed_paths_accept_both_separators() {
        for (path, name, dir) in [
            ("a/b.txt", "b.txt", "a"),
            (r"C:\a\b.txt", "b.txt", "C:/a"),
            ("b.txt", "b.txt", ""),
            ("a/", "", "a"),
            ("", "", ""),
        ] {
            assert_eq!(super::base_name(path), name);
            assert_eq!(super::dir_name(path), dir);
        }
    }

    #[cfg(windows)]
    #[test]
    fn workspace_root_stays_usable_on_network_and_plain_drives() {
        for (path, want) in [
            (r"C:\a\b\", r"C:\a\b"),
            ("C:/a/b", r"C:\a\b"),
            (r"C:\", r"C:\"),
            (r"\\?\C:\a", r"C:\a"),
            (r"\\server\share\p", r"\\server\share\p"),
            (r"\\?\UNC\server\share\p", r"\\server\share\p"),
        ] {
            assert_eq!(super::absolute(path), want);
        }
        let here = std::env::current_dir().unwrap();
        assert_eq!(super::absolute("."), here.to_string_lossy());
    }

    #[test]
    fn workspace_children_match_whole_path_components() {
        let root = "/ws/project";
        for path in ["/ws/project/src", "/ws/project/src/lib.rs"] {
            assert!(super::is_workspace_child(path, root));
        }
        for path in [root, "/ws/project-old/src", "/ws/project/../other"] {
            assert!(!super::is_workspace_child(path, root));
        }
    }
}
