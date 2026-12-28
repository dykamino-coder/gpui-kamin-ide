//! Indentation of a file: how far a tab reaches and what the Tab key inserts.
//! As in VS Code, the file itself decides when it is indented already
//! (`editor.detectIndentation`), the settings decide otherwise.

use gpui_component::input::{Rope, TabSize};
use ropey::LineType::LF;
use serde_json::Value;

/// Lines read for the guess; the rest of a longer file is expected to agree.
const SAMPLE_LINES: usize = 10_000;
/// Widths an indent of spaces may have, the likelier first.
const WIDTHS: [usize; 7] = [2, 4, 6, 8, 3, 5, 7];

/// The `editor.*` settings the host sends (`kamin:editor:options`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Options {
    size: usize,
    spaces: bool,
    detect: bool,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            size: 4,
            spaces: true,
            detect: true,
        }
    }
}

impl Options {
    /// A value of a wrong type or out of range keeps the default.
    pub(crate) fn read(settings: &Value) -> Self {
        let default = Self::default();
        let flag = |name: &str, default| settings[name].as_bool().unwrap_or(default);
        Self {
            size: settings["tabSize"]
                .as_u64()
                .filter(|size| (1..=32).contains(size))
                .map_or(default.size, |size| size as usize),
            spaces: flag("insertSpaces", default.spaces),
            detect: flag("detectIndentation", default.detect),
        }
    }

    pub(crate) fn of_text(&self, path: &str, text: &str) -> TabSize {
        self.of_lines(path, text.lines().map(str::chars))
    }

    pub(crate) fn of_buffer(&self, path: &str, text: &Rope) -> TabSize {
        self.of_lines(path, text.lines_at(0, LF).map(|line| line.chars()))
    }

    fn of_lines(
        &self,
        path: &str,
        lines: impl Iterator<Item = impl Iterator<Item = char>>,
    ) -> TabSize {
        let mut size = TabSize {
            tab_size: self.size,
            hard_tabs: !self.spaces,
        };
        if needs_tabs(path) {
            size.hard_tabs = true;
        } else if self.detect {
            guess(lines, &mut size);
        }
        size
    }
}

/// Files whose language wants tabs: `make` rejects a recipe indented with
/// spaces, `gofmt` rewrites them.
fn needs_tabs(path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let name = name.to_ascii_lowercase();
    matches!(name.as_str(), "makefile" | "gnumakefile" | "go.mod")
        || name.ends_with(".go")
        || name.ends_with(".mk")
        || name.ends_with(".mak")
}

/// Tabs or spaces by the majority of the indented lines. The width of a tab is
/// not written in the file and stays as set; the width of an indent of spaces is
/// the commonest step between neighbouring lines.
fn guess(lines: impl Iterator<Item = impl Iterator<Item = char>>, size: &mut TabSize) {
    let (mut tabs, mut spaces, mut above) = (0usize, 0usize, 0usize);
    let mut steps = [0usize; 9];
    for mut chars in lines.take(SAMPLE_LINES) {
        let mut width = 0usize;
        let first = loop {
            match chars.next() {
                Some(' ') => width += 1,
                other => break other,
            }
        };
        match first {
            Some('\t') if width == 0 => tabs += usize::from(chars.any(|c| !c.is_whitespace())),
            Some(c) if !c.is_whitespace() => {
                spaces += usize::from(width > 1);
                if let Some(step) = steps.get_mut(width.abs_diff(above)) {
                    *step += 1;
                }
                above = width;
            }
            _ => {}
        }
    }
    if tabs == spaces {
        return;
    }
    size.hard_tabs = tabs > spaces;
    if size.hard_tabs {
        return;
    }
    let mut best = 0;
    for width in WIDTHS {
        if steps[width] > best {
            (best, size.tab_size) = (steps[width], width);
        }
    }
    // Levels skipped at once look like a wider indent.
    if size.tab_size == 4 && steps[2] > 0 && steps[2] * 2 >= steps[4] {
        size.tab_size = 2;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn of(path: &str, text: &str, options: Options) -> (usize, bool) {
        let size = options.of_text(path, text);
        let buffer = options.of_buffer(path, &Rope::from_str(text));
        assert_eq!(
            (size.tab_size, size.hard_tabs),
            (buffer.tab_size, buffer.hard_tabs)
        );
        (size.tab_size, size.hard_tabs)
    }

    #[test]
    fn the_file_decides_when_it_is_indented() {
        let default = Options::default();
        assert_eq!(of("a.ts", "a\n  b\n    c\n  d\n", default), (2, false));
        assert_eq!(
            of("a.rs", "a\n    b\n        c\n    d\n", default),
            (4, false)
        );
        assert_eq!(of("a.py", "a\n   b\n      c\n   d\n", default), (3, false));
        assert_eq!(of("a.c", "a\n\tb\n\t\tc\n  d\n", default), (4, true));
        // Blank lines and one space of a doc comment tell nothing.
        assert_eq!(
            of("a.ts", "/**\n * x\n */\n\t\n   \na\n    b\n", default),
            (4, false)
        );
        // A step of two between levels wins over levels closed two at a time.
        let nested = "a\n  b\n    c\nd\n  e\n    f\ng\n    h\ni\n    k\nl\n";
        assert_eq!(of("a.js", nested, default), (2, false));
    }

    #[test]
    fn the_settings_decide_for_a_flat_file_and_without_detection() {
        let set = Options::read(&json!({ "tabSize": 8, "insertSpaces": false }));
        assert_eq!(of("a.txt", "a\nb\n", set), (8, true));
        assert_eq!(of("a.c", "a\n\tb\n", set), (8, true));
        let off = Options::read(&json!({ "tabSize": 3, "detectIndentation": false }));
        assert_eq!(of("a.c", "a\n\tb\n", off), (3, false));
        for wrong in [
            json!({ "tabSize": 0 }),
            json!({ "tabSize": "4" }),
            json!({ "tabSize": 99 }),
            json!(null),
        ] {
            assert_eq!(Options::read(&wrong), Options::default());
        }
    }

    #[test]
    fn a_makefile_and_go_file_always_take_tabs() {
        let spaces = Options::read(&json!({ "tabSize": 8, "insertSpaces": true }));
        for path in ["C:\\p\\Makefile", "/p/rules.mk", "main.go", "GNUmakefile"] {
            assert_eq!(of(path, "", Options::default()), (4, true), "{path}");
            assert_eq!(of(path, "a\n  b\n    c\n", spaces), (8, true), "{path}");
        }
        assert_eq!(of("Makefile.txt", "", Options::default()), (4, false));
    }
}
