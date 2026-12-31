//! The part of a panel's head that belongs to the page under it. Such a page
//! fills the whole panel; the program lays its tabs and buttons over the top of
//! it and tells the page what they leave free.

pub(crate) mod foot;

use gpui::{Bounds, Pixels};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

#[derive(Clone, Default, PartialEq)]
struct Head {
    /// What the program takes from the left and from the right.
    taken: Option<[i32; 2]>,
    /// What the tab says after the name when another tab has the same name.
    folder: Option<String>,
    console: bool,
    /// What the person looks at in Zen: Console, although this page may be off the
    /// screen and draw none. Elsewhere nobody has said.
    mode: Option<bool>,
    // Only a press changes this. Scrolling a console away and back does not.
    writer_switch: i32,
}

static HEADS: LazyLock<Mutex<HashMap<String, Head>>> = LazyLock::new(Mutex::default);

/// Since when the panel of a page waits for it.
static WAITS: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(Mutex::default);

/// The page goes on with the wait of its panel: one sign, from its first frame on.
pub(crate) fn waits(view: &str, since: Option<Instant>) {
    let mut waits = WAITS.lock().unwrap();
    match since {
        Some(since) => waits.insert(view.to_owned(), since),
        None => waits.remove(view),
    };
}

/// `free`: the part of the head for the page `view`, which stands in `panel`.
pub(crate) fn place(view: &str, panel: Bounds<Pixels>, free: Bounds<Pixels>) {
    let side = |from: Pixels, to: Pixels| f32::from(to - from).round().max(0.0) as i32;
    let taken = [
        side(panel.left(), free.left()),
        side(free.right(), panel.right()),
    ];
    change(view, |head| head.taken = Some(taken));
}

pub(crate) fn name_folder(view: &str, folder: Option<&str>) {
    change(view, |head| head.folder = folder.map(str::to_owned));
}

/// Только страница одного чата в видимой части холста рисует терминал.
pub(crate) fn console(view: &str, on: bool) {
    change(view, |head| head.console = on);
}

/// The page learns it before its console is there: it does not offer the field for
/// what the person types for the console (`held`).
pub(crate) fn mode(view: &str, console: bool) {
    change(view, |head| head.mode = Some(console));
}

pub(crate) fn switched_writer(view: &str, console: bool) {
    change(view, |head| {
        let next = head.writer_switch.abs() + 1;
        head.writer_switch = if console { next } else { -next };
    });
}

fn change(view: &str, to: impl FnOnce(&mut Head)) {
    let mut heads = HEADS.lock().unwrap();
    let head = heads.entry(view.to_string()).or_default();
    let before = head.clone();
    to(head);
    let now = head.clone();
    drop(heads);
    if now != before {
        tell(view, &now);
    }
}

/// The same to a new document: its style may be older than the last change.
pub(crate) fn repeat(view: &str) {
    let head = HEADS.lock().unwrap().get(view).cloned();
    if let Some(head) = head {
        tell(view, &head);
    }
    super::held::nudge(view);
}

/// What a document of `view` starts with.
pub(super) fn block(view: &str) -> String {
    let since = WAITS.lock().unwrap().get(view).map(Instant::elapsed);
    let waited = since.map_or_else(String::new, |waited| {
        let ms = waited.as_millis();
        format!("<script>window.__kaminWaited={ms};</script>")
    });
    let head = HEADS.lock().unwrap().get(view).cloned();
    let waited = if head.as_ref().is_some_and(|head| head.console) {
        format!("{waited}<script>window.__kaminZenConsole=true;</script>")
    } else {
        waited
    };
    let waited = match head.as_ref().map(|h| h.writer_switch) {
        Some(n) if n != 0 => format!("{waited}<script>window.__kaminWriterSwitch={n};</script>"),
        _ => waited,
    };
    let waited = match head.as_ref().and_then(|head| head.mode) {
        Some(on) => format!("{waited}<script>window.__kaminConsoleMode={on};</script>"),
        None => waited,
    };
    let rules = head.map(|head| {
        let of = |(name, value)| format!("{name}:{value};");
        rules(&head).into_iter().map(of).collect::<String>()
    });
    match rules {
        Some(rules) if !rules.is_empty() => {
            format!("{waited}<style>:root{{{rules}}}</style>")
        }
        _ => waited,
    }
}

fn rules(head: &Head) -> Vec<(&'static str, String)> {
    let mut rules = Vec::new();
    if let Some([left, right]) = head.taken {
        let height = kamin_metrics::PANEL_HEAD as i32;
        rules.push(("--kamin-head", format!("{height}px")));
        rules.push(("--kamin-head-left", format!("{left}px")));
        rules.push(("--kamin-head-right", format!("{right}px")));
    }
    if let Some(folder) = &head.folder {
        rules.push(("--kamin-head-folder", css_text(&format!(" · {folder}"))));
    }
    rules
}

/// A text as a value of a style: nothing in it can end the value.
fn css_text(text: &str) -> String {
    let safe = |c: char| match c {
        'a'..='z' | 'A'..='Z' | '0'..='9' => c.to_string(),
        c => format!("\\{:x} ", c as u32),
    };
    format!("\"{}\"", text.chars().map(safe).collect::<String>())
}

fn tell(view: &str, head: &Head) {
    let mut set = String::new();
    if head.folder.is_none() {
        set.push_str("s.removeProperty('--kamin-head-folder');");
    }
    for (name, value) in rules(head) {
        let value = serde_json::Value::from(value);
        set.push_str(&format!("s.setProperty('{name}',{value});"));
    }
    // Стартовое значение и повтор после загрузки закрывают гонку с созданием CEF.
    let on = head.console;
    let switch = head.writer_switch;
    set.push_str(&format!("window.__kaminWriterSwitch={switch};"));
    if let Some(mode) = head.mode {
        set.push_str(&format!("window.__kaminConsoleMode={mode};"));
    }
    set.push_str(&format!("if(!!window.__kaminZenConsole!=={on}){{window.__kaminZenConsole={on};window.dispatchEvent(new Event('kamin-zen-console'));}}"));
    super::execute_script(
        view,
        &format!("{{const s=document.documentElement.style;{set}}}"),
    );
}
#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, px, size};

    #[test]
    fn a_new_document_starts_with_the_place_it_has() {
        let area = |x: f32, w: f32| Bounds::new(point(px(x), px(80.)), size(px(w), px(56.)));
        assert_eq!(block("head-test"), "");
        place("head-test", area(300., 700.), area(430.4, 520.));
        assert_eq!(
            block("head-test"),
            "<style>:root{--kamin-head:56px;--kamin-head-left:130px;--kamin-head-right:50px;}</style>"
        );
    }

    #[test]
    fn a_page_goes_on_with_the_wait_of_its_panel() {
        let ago = Instant::now() - std::time::Duration::from_secs(2);
        waits("wait-test", Some(ago));
        let head = block("wait-test");
        assert!(head.starts_with("<script>window.__kaminWaited=2"), "{head}");
        waits("wait-test", None);
        assert_eq!(block("wait-test"), "");
    }

    #[test]
    fn a_press_survives_page_replacement_and_scrolling() {
        switched_writer("pressed", true);
        console("pressed", true);
        console("pressed", false);
        assert!(block("pressed").contains("__kaminWriterSwitch=1"));
        switched_writer("pressed", false);
        assert!(block("pressed").contains("__kaminWriterSwitch=-2"));
        assert!(!block("beside").contains("__kaminWriterSwitch"));
    }

    #[test]
    fn console_is_local_to_a_visible_zen_page() {
        console("zen-test", true);
        assert!(block("zen-test").contains("__kaminZenConsole=true"));
        assert_eq!(block("ordinary-test"), "");
        console("zen-test", false);
        assert_eq!(block("zen-test"), "");
    }

    #[test]
    fn a_page_beyond_the_edge_knows_that_its_console_comes() {
        mode("mode-test", true);
        console("mode-test", false);
        let head = block("mode-test");
        assert!(head.contains("__kaminConsoleMode=true"), "{head}");
        assert!(!head.contains("__kaminZenConsole"), "{head}");
        mode("mode-test", false);
        assert!(block("mode-test").contains("__kaminConsoleMode=false"));
    }

    #[test]
    fn a_folder_with_quotes_stays_one_value() {
        name_folder("name-test", Some("a\"}</style>"));
        assert_eq!(
            block("name-test"),
            "<style>:root{--kamin-head-folder:\"\\20 \\b7 \\20 a\\22 \\7d \\3c \\2f style\\3e \";}</style>"
        );
        name_folder("name-test", None);
        assert_eq!(block("name-test"), "");
    }
}
