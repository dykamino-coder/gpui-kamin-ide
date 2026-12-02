//! One layer run per paragraph line keeps glyphs, backgrounds and decorations
//! in their original CSS paint order. A decoration change repaints affected
//! lines, like Blink's text fragment display item; run count is independent
//! of words, bidi fragments and decoration paint positions.
use super::*;
use crate::text::inline::{DecorPiece, PieceStyle, decor_pieces, decor_spans};
use gpui::{Bounds, HostRun, Pixels, Point, Window, point};
use std::cell::{Cell, RefCell};
use std::ops::Range;
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, Ordering};

/// What the decorated runs of a paragraph were made of (`inline::decor_pieces`)
/// and the places of its last paint.
pub(crate) struct DecorSource {
    pub(super) pieces: Vec<DecorPiece>,
    pub(super) styles: Vec<PieceStyle>,
    /// One value for the kept paragraphs of a document (`Sealed::decor_base`).
    pub(super) base: Rc<gpui::TextStyle>,
    /// The paragraph's element: the owner of its decoration runs.
    pub(super) owner: u32,
    pub(super) paint: PaintPlaces,
}

/// The decoration places of the last paint of a paragraph.
#[derive(Default)]
pub(crate) struct PaintPlaces {
    /// The lines of that paint whose decoration places are runs.
    pub(super) lines: RefCell<Vec<LinePaint>>,
    /// The number of that paint (`HostRun[2]`), unique among paragraphs.
    pub(super) number: Cell<u32>,
    /// The paint selected text: its runs are not the paragraph's own.
    pub(super) selected: Cell<bool>,
    /// The current line number and its band.
    pub(super) at: Cell<u32>,
    band: Cell<Bounds<Pixels>>,
    /// The bounds of the paragraph in that paint.
    bounds: Cell<Bounds<Pixels>>,
    /// Replaying a line preserves the inputs of its recorded paint.
    pub(super) repainting: Cell<bool>,
}

impl DecorHost {
    /// The decorated runs of `pieces`, the pieces of the paragraph of element
    /// `owner`, with base style `base`. `kept`: the shared base of a
    /// paragraph its build records; the pieces are kept then, when an inline
    /// element's decoration may change alone (`restyle_decorations`). A
    /// paragraph no record holds keeps nothing: no restyle can find it.
    pub(crate) fn keep(
        &mut self,
        pieces: &[crate::text::inline::Piece],
        base: &gpui::TextStyle,
        owner: u64,
        kept: Option<Rc<gpui::TextStyle>>,
        vcx: crate::values::ValueCx<'_>,
    ) -> Vec<DecorSpan> {
        let (mut pieces, mut styles) = decor_pieces(pieces, owner);
        let spans = decor_spans(&pieces, &styles, base, vcx);
        self.source = kept.and_then(|base| {
            let owner = u32::try_from(owner).ok().filter(|&o| o != 0)?;
            styles.iter().any(|s| s.inline(owner)).then(|| {
                pieces.shrink_to_fit();
                styles.shrink_to_fit();
                Box::new(DecorSource {
                    pieces,
                    styles,
                    base,
                    owner,
                    paint: PaintPlaces::default(),
                })
            })
        });
        spans
    }
}

/// The input of a painted line, for its decorations painted again without
/// the paragraph's lines (a kept paragraph drops them, `keep_painted`).
#[derive(Clone)]
pub(super) enum LinePaint {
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
    /// The decorated runs of `pieces`, those of element `owner`; `kept`: the
    /// shared base style when a record will keep the paragraph.
    pub fn decorations(
        mut self,
        pieces: &[crate::text::inline::Piece],
        base: &gpui::TextStyle,
        owner: u64,
        kept: Option<Rc<gpui::TextStyle>>,
        vcx: crate::values::ValueCx<'_>,
    ) -> Self {
        self.invalidate_prepared();
        self.decor_spans = self.decor_host.keep(pieces, base, owner, kept, vcx);
        self
    }

    /// The places of this paint.
    pub(super) fn places(&self) -> Option<&PaintPlaces> {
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
        let Some(places) = self.places().filter(|p| !p.repainting.get()) else {
            return;
        };
        let b = places.bounds.get();
        let bottom = top + self.line_height;
        places.band.set(Bounds::from_corners(
            point(b.left(), top),
            point(b.right(), bottom),
        ));
        let mut lines = places.lines.take();
        places.at.set(lines.len() as u32);
        lines.push(paint);
        places.lines.replace(lines);
    }

    /// `paint_line` of a flat line is painted next.
    pub(crate) fn decor_flat_line(&self, range: &Range<usize>, at: Point<Pixels>, suffix: &str) {
        if self.places().is_some_and(|p| !p.repainting.get()) {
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
        if self.places().is_some_and(|p| !p.repainting.get()) {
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

    /// Record the entire line as one run in its original command order.
    pub(crate) fn decor_line_run<R>(
        &self,
        window: &mut Window,
        paint: impl FnOnce(&mut Window) -> R,
    ) -> R {
        let Some(source) = self.decor_host.source.as_ref() else {
            return paint(window);
        };
        let places = &source.paint;
        // Inline box bands already own runs. A nested host would unhold
        // them, so changing this line's decoration rebuilds the frame.
        if places.repainting.get() || places.lines.borrow().is_empty() || self.prepared().has_bands
        {
            return paint(window);
        }
        let key: HostRun = [places.at.get(), 0, places.number.get(), 0, 0, 0];
        window.with_host_run(source.owner, places.band.get(), key, paint)
    }

    /// Paint decorations before or after glyphs within the shared line run.
    pub(crate) fn decor_place(&self, window: &mut Window, paint: impl FnOnce(&Self, &mut Window)) {
        if self.decor_on() {
            paint(self, window);
        }
    }

    /// The owner of the paragraph's decoration runs (`0`: none).
    pub(crate) fn decor_owner(&self) -> u32 {
        self.decor_host.source.as_ref().map_or(0, |s| s.owner)
    }

    /// No record keeps this paragraph: its decorations paint as ordinary
    /// commands, and nothing of their source is kept.
    pub(crate) fn drop_decor_source(&mut self) {
        self.decor_host.source = None;
    }
}
