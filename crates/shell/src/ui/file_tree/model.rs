//! Модель дерева файлов: записи, декорации, состояние, пути.

use kamin_theme::Palette;
use std::collections::{BTreeSet, HashMap};

#[derive(Clone)]
pub struct DirEntry {
    pub name: String,
    pub is_dir: bool,
    /// A symbolic link or a junction. `is_dir` describes what it leads to.
    pub linked: bool,
}
/// FileDecorationDto хоста (badge + ThemeColor id); tooltip не показываем.
#[derive(Clone)]
pub struct Deco {
    pub badge: Option<String>,
    pub color: Option<String>,
    /// `FileDecoration.tooltip` — подсказка строки и бейджа
    /// (`data-tooltip={deco?.tooltip ?? path}`).
    pub tooltip: Option<String>,
}
/// ThemeColor id → цвет палитры (COLOR_MAP file-decorations.ts 1:1,
/// fallback accent_blue как в оригинале).
pub fn deco_color(id: &str, p: &Palette) -> kamin_theme::Color {
    match id {
        "gitDecoration.modifiedResourceForeground" => p.accent_orange,
        "gitDecoration.untrackedResourceForeground"
        | "gitDecoration.addedResourceForeground"
        | "gitDecoration.stageModifiedResourceForeground" => p.accent_green,
        "gitDecoration.deletedResourceForeground"
        | "gitDecoration.conflictingResourceForeground" => p.accent_red,
        "gitDecoration.ignoredResourceForeground" => p.text_disabled,
        "gitDecoration.submoduleResourceForeground" => p.accent_blue,
        "list.errorForeground" | "problemsErrorIcon.foreground" => p.accent_red,
        "list.warningForeground" | "problemsWarningIcon.foreground" => p.accent_yellow,
        _ => p.accent_blue,
    }
}
/// Состояние дерева: кэш листингов + раскрытые пути + ожидающие листинга
/// (spinner) (владеет RootView).
#[derive(Default)]
pub struct TreeState {
    /// Программный скролл дерева (Locate → scroll-to-row).
    pub scroll: gpui::UniformListScrollHandle,
    pub cache: HashMap<String, Vec<DirEntry>>,
    pub expanded: BTreeSet<String>,
    /// Пути с запрошенным, но не пришедшим листингом → chevron-spinner.
    pub loading: BTreeSet<String>,
    /// Хост индексирует воркспейс (kamin:index:status) — бейдж в хедере.
    pub indexing: bool,
    /// Мультиселект: выбранные пути (клик = один, Ctrl+клик = toggle).
    pub selected: BTreeSet<String>,
    /// Якорь Shift-диапазона ( из `file-selection.ts`).
    pub anchor: Option<String>,
    /// FileDecorationProvider-кэш: path → Some(deco)|None («запрошено, пусто»).
    pub deco: HashMap<String, Option<Deco>>,
    /// `.flash` после Locate: путь строки + счётчик запусков (ключ анимации,
    /// иначе повторный Locate по тому же файлу не перезапускает вспышку).
    pub flash: Option<(String, u64)>,
}
impl TreeState {
    /// Папка ли `path`. Своего листинга у ни разу не открытой папки нет —
    /// её вид известен из листинга родителя.
    pub fn is_dir(&self, path: &str) -> bool {
        if self.cache.contains_key(path) {
            return true;
        }
        let Some((parent, name)) = path.rsplit_once(['/', '\\']) else {
            return false;
        };
        // У корня диска разделитель — часть имени папки.
        let same = |dir: &str| same_path(dir.trim_end_matches(['/', '\\']), parent);
        self.cache
            .iter()
            .filter(|(dir, _)| same(dir))
            .flat_map(|(_, entries)| entries)
            .any(|entry| entry.is_dir && same_path(&entry.name, name))
    }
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
pub fn join(dir: &str, name: &str) -> String {
    let sep = if dir.ends_with('\\') || dir.ends_with('/') {
        ""
    } else {
        "\\"
    };
    format!("{dir}{sep}{name}")
}
/// One line of the tree. The panel draws only the lines in view, so a folder of
/// any size is listed whole.
pub enum TreeRow {
    Root,
    Entry {
        entry: DirEntry,
        path: String,
        depth: usize,
        /// The first folder or the first file of its folder.
        first_of_kind: bool,
    },
    /// Stands in for the content of a folder: not listed yet, or empty.
    Note {
        text: &'static str,
        depth: usize,
    },
}

/// The open part of the tree, top to bottom.
pub fn tree_rows(tree: &TreeState, root: &str) -> Vec<TreeRow> {
    fn walk(tree: &TreeState, dir: &str, depth: usize, out: &mut Vec<TreeRow>) {
        let Some(entries) = tree.cache.get(dir) else {
            let text = "Loading…";
            return out.push(TreeRow::Note { text, depth });
        };
        if entries.is_empty() {
            let text = "(empty)";
            return out.push(TreeRow::Note { text, depth });
        }
        let mut seen = [false; 2];
        for entry in entries {
            let path = join(dir, &entry.name);
            let first_of_kind = !std::mem::replace(&mut seen[usize::from(entry.is_dir)], true);
            let open = (entry.is_dir && tree.expanded.contains(&path)).then(|| path.clone());
            out.push(TreeRow::Entry {
                entry: entry.clone(),
                path,
                depth,
                first_of_kind,
            });
            if let Some(path) = open {
                walk(tree, &path, depth + 1, out);
            }
        }
    }
    let mut out = vec![TreeRow::Root];
    if tree.expanded.contains(root) {
        walk(tree, root, 1, &mut out);
    }
    out
}

/// Paths of the tree in the order they are shown: a Shift range runs over them.
pub fn visible_order(tree: &TreeState, root: &str) -> Vec<String> {
    let path = |row| match row {
        TreeRow::Root => Some(root.to_string()),
        TreeRow::Entry { path, .. } => Some(path),
        TreeRow::Note { .. } => None,
    };
    tree_rows(tree, root).into_iter().filter_map(path).collect()
}

/// The line of a path, for scrolling to it.
pub fn row_index(tree: &TreeState, root: &str, target: &str) -> Option<usize> {
    tree_rows(tree, root).iter().position(|row| match row {
        TreeRow::Root => same_path(root, target),
        TreeRow::Entry { path, .. } => same_path(path, target),
        TreeRow::Note { .. } => false,
    })
}

#[cfg(test)]
mod tests {
    use super::{DirEntry, TreeState, row_index, same_path, tree_rows, visible_order};

    #[test]
    fn a_long_folder_is_listed_whole_and_notes_count_as_lines() {
        let entry = |name: String, is_dir| DirEntry {
            name,
            is_dir,
            linked: false,
        };
        let mut tree = TreeState::default();
        let mut root = vec![entry("empty".into(), true), entry("new".into(), true)];
        root.extend((0..5000).map(|n| entry(format!("{n}.txt"), false)));
        tree.cache.insert(r"C:\ws".into(), root);
        tree.cache.insert(r"C:\ws\empty".into(), Vec::new());
        for open in [r"C:\ws", r"C:\ws\empty", r"C:\ws\new"] {
            tree.expanded.insert(open.into());
        }
        // The root, two folders with a note under each, the files.
        assert_eq!(tree_rows(&tree, r"C:\ws").len(), 5005);
        assert_eq!(visible_order(&tree, r"C:\ws").len(), 5003);
        assert_eq!(row_index(&tree, r"C:\ws", r"c:/ws/new"), Some(3));
        assert_eq!(row_index(&tree, r"C:\ws", r"C:\ws\4999.txt"), Some(5004));
        assert_eq!(row_index(&tree, r"C:\ws", r"C:\ws\gone"), None);
    }

    #[test]
    fn path_comparison_preserves_separators_and_unicode_lowercasing() {
        assert!(same_path(r"C:\Project\README", "c:/project/readme"));
        assert!(!same_path("a//b", "a/b"));
        assert!(!same_path("a/b", "a/bc"));
        assert!(same_path("K", "k"));
        assert!(same_path(r"İ\ΟΣ", "i\u{307}/ος"));
        assert!(!same_path("Straße", "STRASSE"));
    }
}
