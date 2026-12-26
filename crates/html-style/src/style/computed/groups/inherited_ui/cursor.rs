//! Cursor retains CSS and its parsed fallback; consumers do not parse the string again.

/// A computed cursor with its validated, case-insensitive keyword.
#[derive(Clone, Debug, PartialEq)]
pub struct CursorValue {
    css: String,
    keyword: &'static str,
}

impl CursorValue {
    pub fn parse(value: &str) -> Option<Self> {
        let words = crate::style::css::split_args(value);
        let keyword = words.last()?.trim().to_ascii_lowercase();
        let keyword = [
            "auto",
            "default",
            "none",
            "context-menu",
            "help",
            "pointer",
            "progress",
            "wait",
            "cell",
            "crosshair",
            "text",
            "vertical-text",
            "alias",
            "copy",
            "move",
            "no-drop",
            "not-allowed",
            "grab",
            "grabbing",
            "all-scroll",
            "col-resize",
            "row-resize",
            "n-resize",
            "e-resize",
            "s-resize",
            "w-resize",
            "ne-resize",
            "nw-resize",
            "se-resize",
            "sw-resize",
            "ew-resize",
            "ns-resize",
            "nesw-resize",
            "nwse-resize",
            "zoom-in",
            "zoom-out",
        ]
        .into_iter()
        .find(|known| *known == keyword)?;
        let images = words[..words.len() - 1]
            .iter()
            .all(|w| w.trim().starts_with("url(") && w.contains(')'));
        images.then(|| Self {
            css: value.to_owned(),
            keyword,
        })
    }

    pub fn keyword(&self) -> &'static str {
        self.keyword
    }
}

impl std::ops::Deref for CursorValue {
    type Target = str;

    fn deref(&self) -> &str {
        &self.css
    }
}
