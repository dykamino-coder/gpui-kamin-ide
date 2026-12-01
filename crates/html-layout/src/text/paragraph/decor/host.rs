//! The decorations of a paragraph as runs of the scene layer
//! (`gpui::Window::with_host_run`), and a paint-only change of an inline
//! element's text decoration drawn into them without a build.
//!
//! Each place a line paints decorations (before the glyphs of a visual run or
//! a word, after them, and the gap before a justified word) is a run of the
//! paragraph's element, keyed by the line and the place, empty where nothing
//! is decorated. Every such place is visited whether the paragraph has
//! decorations or not, so the runs are the same for any decoration. A change
//! of an element's decoration makes the decorated runs again from the
//! element's new values (`restyle_decorations`); the lines it touches paint
//! their decorations again into their runs, the line computed as at its paint
//! and only the decoration of the run painted (`repaint_decor`). Blink
//! invalidates the text fragments of the element whose decoration changed
//! and repaints their display items (`ComputedStyle::TextDecorationOrColorChanged`,
//! `computed_style.cc:855`); here the glyphs and the other boxes stay as recorded.

use super::*;
use crate::style::computed::{BoxStyle, ResetTextBox};
use crate::text::inline::spans::decor::plain_decor;
use crate::text::inline::{DecorInk, DecorPiece, decor_spans};
use crate::text::paragraph::prepared::paint_runs::PaintRuns;
use gpui::{App, Bounds, HostRun, Pixels, Point, Window};
use std::cell::{Cell, RefCell};
use std::ops::Range;
use std::rc::Rc;

/// What the decorated runs of a paragraph were made of (`inline::decor_pieces`).
pub(crate) struct DecorSource {
    pieces: Vec<DecorPiece>,
    base: gpui::TextStyle,
    /// The paragraph's element: the owner of its decoration runs.
    owner: u32,
}

impl DecorSource {
    pub(crate) fn new(pieces: Vec<DecorPiece>, base: gpui::TextStyle, owner: u32) -> Self {
        Self {
            pieces,
            base,
            owner,
        }
    }
}

/// The input of a painted line, for its decorations painted again without
/// the paragraph's lines (a kept paragraph drops them, `keep_painted`).
#[derive(Clone)]
enum LinePaint {
    /// `paint_line(range, own runs, at, suffix)`.
    Flat {
        range: Range<usize>,
        at: Point<Pixels>,
        suffix: String,
    },
    /// `paint_justified(range, measure, free, width, bounds, y, pad, dx)`.
    Justified {
        range: Range<usize>,
        free: Pixels,
        width: Pixels,
        bounds: Bounds<Pixels>,
        y: Pixels,
        pad: (f32, f32),
        dx: Pixels,
    },
}

/// The decoration runs of the last paint.
#[derive(Default)]
pub(crate) struct DecorHost {
    /// The lines of the last paint whose decoration places are runs.
    lines: RefCell<Vec<LinePaint>>,
    /// The number of that paint (`HostRun[2]`), unique among paragraphs.
    paint: Cell<u32>,
    /// The paint selected text: its runs are not the paragraph's own.
    selected: Cell<bool>,
    /// The line being painted, its next decoration place and its band.
    at: Cell<(u32, u32)>,
    band: Cell<Bounds<Pixels>>,
    /// Paint only the decoration of place (line, place) (`repaint_decor`).
    only: Cell<Option<(u32, u32)>>,
}

thread_local! {
    static PAINTS: Cell<u32> = const { Cell::new(0) };
}

impl Paragraph {
    /// The paragraph's decoration places are runs of this paint, when the
    /// paragraph keeps its decorated pieces; `selected`: the paint's runs
    /// carry a selection.
    pub(crate) fn decor_paint_begin(&self, selected: bool) {
        let host = &self.decor_host;
        host.lines.borrow_mut().clear();
        let paint = PAINTS.with(|n| {
            n.set(n.get().wrapping_add(1).max(1));
            n.get()
        });
        host.paint.set(paint);
        host.selected.set(selected);
    }

    /// Line `paint` of band `band` is painted next.
    fn decor_line(&self, paint: LinePaint, band: Bounds<Pixels>) {
        if self.decor_source.is_none() || self.decor_host.only.get().is_some() {
            return;
        }
        let mut lines = self.decor_host.lines.borrow_mut();
        self.decor_host.at.set((lines.len() as u32, 0));
        self.decor_host.band.set(band);
        lines.push(paint);
    }

    /// `paint_line` of a flat line is painted next.
    pub(crate) fn decor_flat_line(
        &self,
        range: &Range<usize>,
        at: Point<Pixels>,
        suffix: &str,
        band: Bounds<Pixels>,
    ) {
        if self.decor_source.is_some() {
            let suffix = suffix.to_string();
            self.decor_line(
                LinePaint::Flat {
                    range: range.clone(),
                    at,
                    suffix,
                },
                band,
            );
        }
    }

    /// `paint_justified` of a line is painted next.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn decor_justified_line(
        &self,
        range: &Range<usize>,
        free: Pixels,
        width: Pixels,
        bounds: Bounds<Pixels>,
        y: Pixels,
        pad: (f32, f32),
        dx: Pixels,
        band: Bounds<Pixels>,
    ) {
        if self.decor_source.is_some() {
            let range = range.clone();
            let line = LinePaint::Justified {
                range,
                free,
                width,
                bounds,
                y,
                pad,
                dx,
            };
            self.decor_line(line, band);
        }
    }

    /// Only the decorations of one place are painted (`repaint_decor`): the
    /// glyphs, bands and marks of the line are not.
    pub(crate) fn decor_only(&self) -> bool {
        self.decor_host.only.get().is_some()
    }

    /// A place of the line where `paint` paints decorations: a run of the
    /// paragraph's element in a recorded layer, painted when the paragraph
    /// has decorations.
    pub(crate) fn decor_place(&self, window: &mut Window, paint: impl FnOnce(&Self, &mut Window)) {
        let host = &self.decor_host;
        let (line, place) = host.at.get();
        host.at.set((line, place + 1));
        if let Some(only) = host.only.get() {
            if only == (line, place) {
                paint(self, window);
            }
            return;
        }
        let decor = self.decor_on();
        let owner = self.decor_source.as_ref().map_or(0, |s| s.owner);
        if owner == 0 || host.lines.borrow().is_empty() {
            if decor {
                paint(self, window);
            }
            return;
        }
        let key: HostRun = [line, place, host.paint.get(), 0, 0, 0];
        window.with_host_run(owner, host.band.get(), key, |window| {
            if decor {
                paint(self, window);
            }
        });
    }

    /// The owner of the paragraph's decoration runs (`0`: none).
    pub fn decor_owner(&self) -> u32 {
        self.decor_source.as_ref().map_or(0, |s| s.owner)
    }

    /// Whether run `key` of this paragraph's last paint is painted again by
    /// `repaint_decor`: a run of that paint, without a selection.
    pub fn decor_run_known(&self, key: &HostRun) -> bool {
        let host = &self.decor_host;
        key[2] == host.paint.get()
            && !host.selected.get()
            && (key[0] as usize) < host.lines.borrow().len()
    }

    /// Whether run `key` lies on a line that holds bytes of `range`.
    pub fn decor_run_touches(&self, key: &HostRun, range: &Range<usize>) -> bool {
        let lines = self.decor_host.lines.borrow();
        lines.get(key[0] as usize).is_some_and(|line| {
            let r = match line {
                LinePaint::Flat { range, .. } | LinePaint::Justified { range, .. } => range,
            };
            r.start < range.end && range.start < r.end.max(r.start + 1)
        })
    }

    /// Paint the decorations of run `key` again, as the paint of its line
    /// placed them (`decor_run_known`).
    pub fn repaint_decor(&self, key: HostRun, window: &mut Window, cx: &mut App) {
        let Some(line) = self.decor_host.lines.borrow().get(key[0] as usize).cloned() else {
            return;
        };
        let host = &self.decor_host;
        host.only.set(Some((key[0], key[1])));
        host.at.set((key[0], 0));
        match line {
            LinePaint::Flat { range, at, suffix } => {
                let runs = PaintRuns::borrowed(&self.runs, &self.prepared().run_ends);
                self.paint_line(&range, &runs, at, &suffix, window, cx);
            }
            LinePaint::Justified {
                range,
                free,
                width,
                bounds,
                y,
                pad,
                dx,
            } => {
                let segs = self.measure(window);
                self.paint_justified(&range, &segs, free, width, bounds, y, pad, dx, window, cx);
            }
        }
        host.only.set(None);
    }

    /// The decorated runs of the paragraph with the text-decoration values of
    /// element `node` taken from `text` (a paint-only restyle,
    /// `Computed::with_paint_of`), as a fresh build makes them: the bytes
    /// whose lines paint other decorations now, or `None`, the paragraph
    /// unchanged, when the change is not of this kind: the element's text is
    /// not one style of an inline box of this paragraph, its decorations
    /// list is ambiguous (`BoxStyle::redecorated`), a decoration is painted
    /// across fragments (patterned, inset), or the paint's runs are not the
    /// paragraph's own (selection, run underlines of the text system).
    pub fn restyle_decorations(
        &mut self,
        node: u64,
        inner: &[u64],
        text: &ResetTextBox,
        vcx: crate::values::ValueCx<'_>,
    ) -> Result<Range<usize>, &'static str> {
        let selected = self.decor_host.selected.get();
        // Lines of the text system paint only without decorated runs
        // (`selection_runs` strips them otherwise).
        let own_lines = self.decor_spans.is_empty()
            && self
                .runs
                .iter()
                .any(|r| r.underline.is_some() || r.strikethrough.is_some());
        let source = self
            .decor_source
            .as_mut()
            .ok_or("the paragraph keeps no decorated pieces")?;
        if selected {
            return Err("its last paint showed a selection");
        }
        if own_lines || self.vertical || node == 0 {
            return Err("vertical text or text-system underlines");
        }
        let mut style: Option<Rc<BoxStyle>> = None;
        let inside = |n: u64| n == node || inner.binary_search(&n).is_ok();
        for p in source.pieces.iter().filter(|p| p.node == node) {
            let s = p
                .style
                .as_ref()
                .ok_or("a piece of the element keeps no style")?;
            match &style {
                Some(t) if Rc::ptr_eq(t, s) => {}
                Some(_) => return Err("the element's text has several styles"),
                None => style = Some(s.clone()),
            }
        }
        let style = style.ok_or("the element has no text of its own here")?;
        let new = Rc::new(
            style
                .redecorated(text, vcx)
                .ok_or("its decorations list is ambiguous or its font size relative")?,
        );
        // The element's list leads the list of each inline descendant
        // (`cascade::inherit::decorate`): the descendants take the new one
        // before their own lines.
        let (old, now) = (&style.decors, &new.decors);
        let mut restyled: Vec<(Rc<BoxStyle>, Rc<BoxStyle>)> = vec![(style.clone(), new.clone())];
        let mut pieces = source.pieces.clone();
        let mut ranges: Vec<(Range<usize>, Rc<BoxStyle>)> = Vec::new();
        let mut at = 0;
        for p in pieces.iter_mut() {
            let range = at..at + p.len;
            at = range.end;
            if !inside(p.node) {
                continue;
            }
            let s = p
                .style
                .clone()
                .ok_or("a piece of the element keeps no style")?;
            if p.ink != DecorInk::of(&s) {
                return Err("a piece of the element is decorated otherwise than its style");
            }
            let to = match restyled.iter().find(|(from, _)| Rc::ptr_eq(from, &s)) {
                Some((_, to)) => to.clone(),
                None => {
                    let tail = s
                        .decors
                        .strip_prefix(&old[..])
                        .ok_or("a descendant's decorations do not lead with the element's")?;
                    let mut d = (*s).clone();
                    d.decors = now.iter().chain(tail).cloned().collect::<Vec<_>>().into();
                    let d = Rc::new(d);
                    restyled.push((s.clone(), d.clone()));
                    d
                }
            };
            p.ink = DecorInk::of(&to);
            p.style = Some(to.clone());
            ranges.push((range, to));
        }
        // The runs of the element carry its lines as a fresh build gives
        // them (`inline::runs`); a run across its edge is another style.
        let mut lines = Vec::new();
        let mut start = 0;
        for (i, run) in self.runs.iter().enumerate() {
            let run_range = start..start + run.len;
            start = run_range.end;
            let held = ranges
                .iter()
                .find(|(r, _)| r.start <= run_range.start && run_range.end <= r.end);
            let meets = ranges
                .iter()
                .any(|(r, _)| r.start < run_range.end && run_range.start < r.end);
            match held {
                Some((_, s)) if run.len != 0 => lines.push((i, s.underline(), s.line_through())),
                None if meets => return Err("a text run crosses the element's edge"),
                _ => {}
            }
        }
        let ranges: Vec<Range<usize>> = ranges.into_iter().map(|(r, _)| r).collect();
        let spans = {
            let spans = decor_spans(&pieces, &source.base, vcx);
            let plain = |s: &[DecorSpan]| {
                s.iter()
                    .flat_map(|s| &s.items)
                    .all(|i| plain_decor(&i.decor))
            };
            if !plain(&spans) || !plain(&self.decor_spans) {
                return Err("a decoration is patterned or inset");
            }
            source.pieces = pieces;
            spans
        };
        // The bytes of the element and of every decorated run that meets it,
        // before and after: their decorations may lie otherwise now.
        let (mut lo, mut hi) = (usize::MAX, 0);
        for r in &ranges {
            lo = lo.min(r.start);
            hi = hi.max(r.end);
        }
        for span in self.decor_spans.iter().chain(&spans) {
            if ranges
                .iter()
                .any(|r| r.start < span.range.end && span.range.start < r.end)
            {
                for item in &span.items {
                    lo = lo.min(item.group.start);
                    hi = hi.max(item.group.end);
                }
            }
        }
        for (i, under, through) in lines {
            let run = &mut self.runs[i];
            let color = run.color;
            run.underline = under.then(|| gpui::UnderlineStyle {
                thickness: gpui::px(1.),
                color: Some(color),
                wavy: false,
            });
            run.strikethrough = through.then(|| gpui::StrikethroughStyle {
                thickness: gpui::px(1.),
                color: Some(color),
            });
        }
        self.decor_spans = spans;
        self.refresh_decorations();
        (lo < hi).then_some(lo..hi).ok_or("the element has no text")
    }

    /// The inline elements whose text this paragraph keeps decorations of
    /// (`restyle_decorations`).
    pub fn decorated_nodes(&self) -> impl Iterator<Item = u64> + '_ {
        let pieces = self
            .decor_source
            .as_ref()
            .map_or(&[][..], |s| &s.pieces[..]);
        pieces.iter().filter(|p| p.style.is_some()).map(|p| p.node)
    }
}
