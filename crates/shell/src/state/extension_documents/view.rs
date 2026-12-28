//! What an extension may do to the view of an open file: show it, select in it,
//! scroll it and colour parts of it. None of this changes the text.
use super::{RootView, focus::offset};
use crate::colors::css_color;
use gpui::{Context, EntityId, FontStyle, FontWeight, HighlightStyle, px};
use gpui_component::input::{EditorState, Rope, TextDecoration, TextDecorationCollection};
use serde::Deserialize;
use std::{collections::HashMap, ops::Range};

/// The colours of extensions, by the decoration type that owns them.
pub(crate) type Painted = HashMap<String, Vec<(EntityId, TextDecorationCollection)>>;

#[derive(Clone, Copy, Deserialize)]
pub(crate) struct Place {
    line: usize,
    character: usize,
}
#[derive(Clone, Copy, Deserialize)]
pub(crate) struct Selection {
    anchor: Place,
    active: Place,
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Lines {
    start_line: usize,
    start_char: usize,
    end_line: usize,
    end_char: usize,
}
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Style {
    is_whole_line: bool,
    color: Option<String>,
    background_color: Option<String>,
    font_style: Option<String>,
    font_weight: Option<String>,
    text_decoration: Option<String>,
}
#[derive(Clone, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(crate) enum View {
    Show {
        uri: String,
    },
    Select {
        uri: String,
        selection: Selection,
    },
    Reveal {
        uri: String,
        range: Lines,
        /// `TextEditorRevealType`: as little as possible, centre, centre if outside, top.
        reveal_type: u8,
    },
    Decorate {
        uri: String,
        key: String,
        style: Style,
        ranges: Vec<Lines>,
    },
    Undecorate {
        key: String,
    },
}

impl Style {
    fn highlight(&self) -> HighlightStyle {
        let color = |text: &Option<String>| text.as_deref().and_then(css_color).map(Into::into);
        let line = self.text_decoration.as_deref().unwrap_or_default();
        HighlightStyle {
            color: color(&self.color),
            background_color: color(&self.background_color),
            font_style: (self.font_style.as_deref() == Some("italic")).then_some(FontStyle::Italic),
            font_weight: match self.font_weight.as_deref() {
                Some("bold" | "bolder") => Some(FontWeight::BOLD),
                Some(weight) => weight.parse().ok().map(FontWeight),
                None => None,
            },
            underline: line.contains("underline").then(|| gpui::UnderlineStyle {
                thickness: px(1.0),
                ..Default::default()
            }),
            strikethrough: line
                .contains("line-through")
                .then(|| gpui::StrikethroughStyle {
                    thickness: px(1.0),
                    ..Default::default()
                }),
            ..Default::default()
        }
    }
}

impl Lines {
    fn bytes(&self, text: &Rope, whole: bool) -> Range<usize> {
        if whole {
            return offset(text, self.start_line, 0)..offset(text, self.end_line, usize::MAX);
        }
        offset(text, self.start_line, self.start_char)..offset(text, self.end_line, self.end_char)
    }
}

/// The scroll offset that shows these lines the way the extension asked for.
fn scrolled(lines: &Lines, how: u8, now: f32, height: f32, line_h: f32, content: f32) -> f32 {
    let top = lines.start_line as f32 * line_h;
    let bottom = (lines.end_line.max(lines.start_line) + 1) as f32 * line_h;
    let inside = top >= now && bottom <= now + height;
    let centre = (top + bottom - height) / 2.0;
    let next = match how {
        1 => centre,
        3 => top,
        _ if inside => now,
        2 => centre,
        _ if top < now || bottom - top > height => top,
        _ => bottom - height,
    };
    next.clamp(0.0, (content - height).max(0.0))
}

fn reveal(state: &mut EditorState, lines: &Lines, how: u8, cx: &mut Context<EditorState>) {
    let at = state.scroll_handle.offset();
    let next = scrolled(
        lines,
        how,
        -f32::from(at.y),
        f32::from(state.scroll_handle.bounds().size.height),
        state.minimap_metrics().1.map_or(20.0, f32::from).max(1.0),
        f32::from(state.scroll_content_height()),
    );
    state.set_scroll_offset(gpui::point(at.x, px(-next)), cx);
}

impl RootView {
    pub(super) fn view_request(&mut self, request: View, cx: &mut Context<Self>) -> bool {
        let input = |view: &Self, uri: &str| Some(view.published_tabs().get(uri)?.input.clone());
        match request {
            View::Show { uri } => {
                self.reveal_file_panel();
                self.open_owned(uri, None);
                cx.notify();
            }
            View::Select { uri, selection } => {
                let Some(input) = input(self, &uri) else {
                    return false;
                };
                input.update(cx, |state, cx| {
                    let at = |place: Place| offset(state.text(), place.line, place.character);
                    let range = at(selection.anchor)..at(selection.active);
                    state.set_selected_range(range, cx);
                });
            }
            View::Reveal {
                uri,
                range,
                reveal_type,
            } => {
                let Some(input) = input(self, &uri) else {
                    return false;
                };
                input.update(cx, |state, cx| reveal(state, &range, reveal_type, cx));
            }
            View::Decorate {
                uri,
                key,
                style,
                ranges,
            } => {
                let Some(input) = input(self, &uri) else {
                    return false;
                };
                let highlight = style.highlight();
                let text = input.read(cx).text();
                let parts = ranges
                    .iter()
                    .map(|lines| lines.bytes(text, style.is_whole_line))
                    .filter(|range| range.start < range.end)
                    .map(|range| TextDecoration::new(range, highlight))
                    .collect();
                let open: Vec<_> = self.ed.all_tabs().map(|t| t.input.entity_id()).collect();
                let sets = self.ed.owners.painted.entry(key).or_default();
                sets.retain(|(id, _)| open.contains(id));
                if let Some((_, set)) = sets.iter().find(|(id, _)| *id == input.entity_id()) {
                    set.set(parts, cx);
                } else {
                    let set =
                        input.update(cx, |st, cx| st.create_decorations_collection(parts, cx));
                    sets.push((input.entity_id(), set));
                }
            }
            View::Undecorate { key } => {
                for (_, set) in self.ed.owners.painted.remove(&key).unwrap_or_default() {
                    set.set(Vec::new(), cx);
                }
            }
        }
        true
    }

    /// The extensions that coloured the files are gone.
    pub(in crate::state) fn forget_painted(&mut self, cx: &mut gpui::App) {
        for (_, set) in std::mem::take(&mut self.ed.owners.painted)
            .into_values()
            .flatten()
        {
            set.set(Vec::new(), cx);
        }
    }
}

#[cfg(test)]
#[path = "view_tests.rs"]
mod tests;
