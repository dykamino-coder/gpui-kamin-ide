//! Text the system composes for a page: IME, dead keys, the emoji panel.
//!
//! Without an input handler GPUI switches the IME off for the whole window, so
//! a focused page registers one. It is active only while the page's focus is in
//! an editable field: elsewhere letters are the page's shortcuts.

use std::collections::HashMap;
use std::ops::Range;
use std::sync::{LazyLock, Mutex};

use cef::ImplBrowserHost;
use gpui::{App, Bounds, InputHandler, Pixels, Point, UTF16Selection, Window};

use super::held::{Said, text as send};

#[derive(Clone, Default)]
struct Field {
    editable: bool,
    /// Length of the text being composed, in UTF-16 units.
    marked: usize,
    /// The composed character at the caret, relative to the page.
    caret: Option<Bounds<Pixels>>,
    /// The candidate window has not followed `caret` yet.
    moved: bool,
}

static FIELDS: LazyLock<Mutex<HashMap<String, Field>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn with<T>(id: &str, f: impl FnOnce(&mut Field) -> T) -> Option<T> {
    let mut fields = FIELDS.lock().ok()?;
    Some(f(fields.entry(id.to_string()).or_default()))
}

/// The page's focus entered or left an editable field.
pub(super) fn set_editable(id: &str, editable: bool) {
    let was = with(id, |field| std::mem::replace(&mut field.editable, editable));
    if was != Some(editable) {
        // GPUI switches the IME after a drawn frame.
        super::repaint_requested();
    }
}

/// Where the page has drawn the composed characters.
pub(super) fn set_caret(id: &str, characters: &[cef::Rect]) {
    let caret = characters.last().map(|r| {
        let px = |v: i32| gpui::px(v as f32);
        Bounds::new(
            gpui::point(px(r.x), px(r.y)),
            gpui::size(px(r.width), px(r.height)),
        )
    });
    let moved = with(id, |field| {
        let moved = caret.is_some() && field.caret != caret;
        field.caret = caret.or(field.caret);
        field.moved |= moved;
        moved
    });
    if moved == Some(true) {
        super::repaint_requested();
    }
}

pub(super) fn forget_view(id: &str) {
    if let Ok(mut fields) = FIELDS.lock() {
        fields.remove(id);
    }
}

const fn range(from: u32, to: u32) -> cef::Range {
    cef::Range { from, to }
}

/// `CefRange::InvalidRange()`: the text goes where the page's caret is.
pub(super) const AT_CARET: cef::Range = range(u32::MAX, u32::MAX);

/// Show `text` as being composed; empty text cancels the composition.
pub(crate) fn compose(id: &str, text: &str, caret: Option<usize>) {
    let len = text.encode_utf16().count();
    let was = with(id, |field| std::mem::replace(&mut field.marked, len));
    if len == 0 {
        if was.is_some_and(|len| len > 0) {
            send(id, Said::Cancelled, |host| host.ime_cancel_composition());
        }
        return;
    }
    let text = text.to_string();
    let caret = caret.map_or(len, |caret| caret.min(len)) as u32;
    send(id, Said::Shown(text.clone()), move |host| {
        let underline = cef::CompositionUnderline {
            size: std::mem::size_of::<cef::sys::_cef_composition_underline_t>(),
            range: range(0, len as u32),
            // Transparent: Chromium takes the colour of the text.
            color: 0,
            background_color: 0,
            thick: 0,
            style: Default::default(),
        };
        host.ime_set_composition(
            Some(&cef::CefString::from(text.as_str())),
            Some(&[underline]),
            Some(&AT_CARET),
            Some(&range(caret, caret)),
        );
    });
}

/// Insert finished text in place of the composed one.
pub(crate) fn commit(id: &str, text: &str) {
    if text.is_empty() {
        return compose(id, "", None);
    }
    super::page_frame::typed(id);
    let composed = with(id, |field| std::mem::take(&mut field.marked));
    if composed.is_none_or(|len| len == 0) {
        // Text without a composition: dead keys, the emoji panel.
        text.chars()
            .for_each(|ch| super::typed::send_without_key(id, ch));
        return;
    }
    let whole = text.to_string();
    send(id, Said::Whole(text.to_string()), move |host| {
        let text = cef::CefString::from(whole.as_str());
        host.ime_commit_text(Some(&text), Some(&AT_CARET), 0);
    });
}

/// Give the focused page an input handler for this frame. Without an id: the
/// window itself, a chosen chat may be on its way (`focus/held.rs`).
pub(crate) fn register(
    id: &str,
    focus: &gpui::FocusHandle,
    bounds: Bounds<Pixels>,
    window: &mut Window,
    cx: &App,
) {
    if !focus.is_focused(window) {
        return;
    }
    let handler = PageText {
        id: id.to_string(),
        bounds,
    };
    window.handle_input(focus, handler, cx);
    if with(id, |field| std::mem::take(&mut field.moved)) == Some(true) {
        window.invalidate_character_coordinates();
    }
}

/// What the system sees of the page's field (probe `webcompose`).
pub(crate) fn probe_state(id: &str) -> (bool, Option<(f32, f32)>) {
    with(id, |field| {
        let caret = field.caret.map(|c| (c.origin.x.into(), c.origin.y.into()));
        (field.editable, caret)
    })
    .unwrap_or_default()
}

struct PageText {
    id: String,
    bounds: Bounds<Pixels>,
}

impl InputHandler for PageText {
    fn accepts_text_input(&mut self, _: &mut Window, _: &mut App) -> bool {
        with(&self.id, |field| field.editable) == Some(true)
    }

    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut App,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: 0..0,
            reversed: false,
        })
    }

    fn marked_text_range(&mut self, _: &mut Window, _: &mut App) -> Option<Range<usize>> {
        let len = with(&self.id, |field| field.marked)?;
        (len > 0).then_some(0..len)
    }

    fn text_for_range(
        &mut self,
        _: Range<usize>,
        _: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut App,
    ) -> Option<String> {
        None
    }

    fn replace_text_in_range(
        &mut self,
        _: Option<Range<usize>>,
        text: &str,
        _: &mut Window,
        _: &mut App,
    ) {
        if self.id.is_empty() {
            return super::held::root_text(text);
        }
        super::held::page_text(&self.id);
        commit(&self.id, text);
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        _: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        _: &mut Window,
        _: &mut App,
    ) {
        if !self.id.is_empty() {
            super::held::page_text(&self.id);
            compose(&self.id, text, selected.map(|range| range.end));
        }
    }

    fn unmark_text(&mut self, _: &mut Window, _: &mut App) {
        if with(&self.id, |field| std::mem::take(&mut field.marked)).is_some_and(|len| len > 0) {
            send(&self.id, Said::Finished, |host| {
                host.ime_finish_composing_text(0)
            });
        }
    }

    fn bounds_for_range(
        &mut self,
        _: Range<usize>,
        _: &mut Window,
        _: &mut App,
    ) -> Option<Bounds<Pixels>> {
        let caret = with(&self.id, |field| field.caret)??;
        Some(Bounds::new(self.bounds.origin + caret.origin, caret.size))
    }

    fn character_index_for_point(
        &mut self,
        _: Point<Pixels>,
        _: &mut Window,
        _: &mut App,
    ) -> Option<usize> {
        None
    }
}
