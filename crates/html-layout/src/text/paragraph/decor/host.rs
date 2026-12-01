//! The decorations of a paragraph as runs of the scene layer
//! (`gpui::Window::with_host_run`). Each place a line paints decorations
//! (before and after the glyphs of a visual run or a word, the gap before a
//! justified word) is a run of the paragraph's element keyed by line and
//! place, empty where nothing is decorated, so the runs are the same for any
//! decoration; a changed decoration (`restyle`) paints again only into the
//! runs of the lines it touches, the line computed as at its paint
//! (`repaint_decor`). Blink repaints the display items of the text whose
//! decoration changed (`computed_style.cc:855`); the glyphs stay as recorded.
use super::*;
use crate::text::inline::{DecorPiece, decor_spans};
use crate::text::paragraph::prepared::paint_runs::PaintRuns;
use gpui::{App, Bounds, HostRun, Pixels, Point, Window, point};
use std::cell::{Cell, RefCell};
use std::ops::Range;
use std::sync::atomic::{AtomicU32, Ordering};

/// What the decorated runs of a paragraph were made of (`inline::decor_pieces`)
/// and the places of its last paint.
pub(crate) struct DecorSource {
    pub(super) pieces: Vec<DecorPiece>,
    pub(super) base: gpui::TextStyle,
    /// The paragraph's element: the owner of its decoration runs.
    pub(super) owner: u32,
    pub(super) paint: PaintPlaces,
}

/// The decoration places of the last paint of a paragraph.
#[derive(Default)]
pub(crate) struct PaintPlaces {
    /// The lines of that paint whose decoration places are runs.
    lines: RefCell<Vec<LinePaint>>,
    /// The number of that paint (`HostRun[2]`), unique among paragraphs.
    number: Cell<u32>,
    /// The paint selected text: its runs are not the paragraph's own.
    pub(super) selected: Cell<bool>,
    /// The line being painted and its next decoration place; its band.
    at: Cell<(u32, u32)>,
    band: Cell<Bounds<Pixels>>,
    /// The bounds of the paragraph in that paint.
    bounds: Cell<Bounds<Pixels>>,
    /// Paint only the decoration of place (line, place) (`repaint_decor`).
    only: Cell<Option<(u32, u32)>>,
}

impl DecorHost {
    /// The decorated runs of `pieces`, the pieces of the paragraph of element
    /// `owner`; the pieces are kept when an inline element's decoration may
    /// change alone (`restyle_decorations`).
    pub(crate) fn keep(
        &mut self,
        pieces: Vec<DecorPiece>,
        base: &gpui::TextStyle,
        owner: u64,
        vcx: crate::values::ValueCx<'_>,
    ) -> Vec<DecorSpan> {
        let spans = decor_spans(&pieces, base, vcx);
        let owner = u32::try_from(owner).unwrap_or(0);
        let inline = pieces.iter().any(|p| p.style.is_some());
        self.source = (owner != 0 && inline).then(|| {
            let (base, paint) = (base.clone(), PaintPlaces::default());
            Box::new(DecorSource {
                pieces,
                base,
                owner,
                paint,
            })
        });
        spans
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

/// The decorations of a paragraph: what their runs were made of with the
/// places of the last paint as runs of the scene layer (kept only where an
/// inline element's decoration may change alone), and the patterned lines
/// waiting to be merged (`decor::flush_decor`).
#[derive(Default)]
pub(crate) struct DecorHost {
    pub(crate) pending: Cell<Vec<super::DecorLine>>,
    pub(crate) source: Option<Box<DecorSource>>,
}

/// Paints of paragraphs so far: each paint keys its runs apart.
static PAINTS: AtomicU32 = AtomicU32::new(0);

impl Paragraph {
    /// The places of this paint.
    fn places(&self) -> Option<&PaintPlaces> {
        self.decor_host.source.as_ref().map(|s| &s.paint)
    }

    /// The decoration places are runs of this paint (when the pieces are
    /// kept); `selected`: its runs carry a selection.
    pub(crate) fn decor_paint_begin(&self, selected: bool, bounds: Bounds<Pixels>) {
        let Some(places) = self.places() else {
            return;
        };
        places.bounds.set(bounds);
        let mut lines = places.lines.take();
        lines.clear();
        places.lines.replace(lines);
        let number = PAINTS
            .fetch_add(1, Ordering::Relaxed)
            .wrapping_add(1)
            .max(1);
        places.number.set(number);
        places.selected.set(selected);
    }

    /// Line `paint`, its top at `top`, is painted next.
    fn decor_line(&self, paint: LinePaint, top: Pixels) {
        let Some(places) = self.places().filter(|p| p.only.get().is_none()) else {
            return;
        };
        let b = places.bounds.get();
        let bottom = top + self.line_height;
        places.band.set(Bounds::from_corners(
            point(b.left(), top),
            point(b.right(), bottom),
        ));
        let mut lines = places.lines.take();
        places.at.set((lines.len() as u32, 0));
        lines.push(paint);
        places.lines.replace(lines);
    }

    /// `paint_line` of a flat line is painted next.
    pub(crate) fn decor_flat_line(&self, range: &Range<usize>, at: Point<Pixels>, suffix: &str) {
        if self.decor_host.source.is_some() {
            let (range, suffix) = (range.clone(), suffix.to_string());
            self.decor_line(LinePaint::Flat { range, at, suffix }, at.y);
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
    ) {
        if self.decor_host.source.is_some() {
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
            self.decor_line(line, y);
        }
    }

    /// Only the decorations of one place are painted (`repaint_decor`): the
    /// glyphs, bands and marks of the line are not.
    pub(crate) fn decor_only(&self) -> bool {
        self.places().is_some_and(|p| p.only.get().is_some())
    }

    /// A place of the line where `paint` paints decorations: a run of the
    /// paragraph's element in a recorded layer, painted when the paragraph
    /// has decorations.
    pub(crate) fn decor_place(&self, window: &mut Window, paint: impl FnOnce(&Self, &mut Window)) {
        let decor = self.decor_on();
        let Some(source) = self.decor_host.source.as_ref() else {
            if decor {
                paint(self, window);
            }
            return;
        };
        let places = &source.paint;
        let (line, place) = places.at.get();
        places.at.set((line, place + 1));
        if let Some(only) = places.only.get() {
            if only == (line, place) {
                paint(self, window);
            }
            return;
        }
        if places.lines.borrow().is_empty() {
            if decor {
                paint(self, window);
            }
            return;
        }
        let key: HostRun = [line, place, places.number.get(), 0, 0, 0];
        window.with_host_run(source.owner, places.band.get(), key, |window| {
            if decor {
                paint(self, window);
            }
        });
    }

    /// The owner of the paragraph's decoration runs (`0`: none).
    pub fn decor_owner(&self) -> u32 {
        self.decor_host.source.as_ref().map_or(0, |s| s.owner)
    }

    /// Whether run `key` of this paragraph's last paint is painted again by
    /// `repaint_decor`: a run of that paint, without a selection.
    pub fn decor_run_known(&self, key: &HostRun) -> bool {
        self.places().is_some_and(|p| {
            key[2] == p.number.get()
                && !p.selected.get()
                && (key[0] as usize) < p.lines.borrow().len()
        })
    }

    /// Whether run `key` lies on a line that holds bytes of `range`.
    pub fn decor_run_touches(&self, key: &HostRun, range: &Range<usize>) -> bool {
        self.places().is_some_and(|p| {
            p.lines.borrow().get(key[0] as usize).is_some_and(|line| {
                let r = match line {
                    LinePaint::Flat { range, .. } | LinePaint::Justified { range, .. } => range,
                };
                r.start < range.end && range.start < r.end.max(r.start + 1)
            })
        })
    }

    /// Paint the decorations of run `key` again, as the paint of its line
    /// placed them (`decor_run_known`).
    pub fn repaint_decor(&self, key: HostRun, window: &mut Window, cx: &mut App) {
        let Some(places) = self.places() else {
            return;
        };
        let Some(line) = places.lines.borrow().get(key[0] as usize).cloned() else {
            return;
        };
        places.only.set(Some((key[0], key[1])));
        places.at.set((key[0], 0));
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
        places.only.set(None);
    }
}
