//! KaminIDE patch: tab stops of a source line. A shaper gives `\t` no stop:
//! DirectWrite draws no glyph for it and its advance is lost, other platforms
//! give it the width of some glyph. The tab is therefore shaped as a space (one
//! byte for one byte, so every index stays) and the glyphs after it move to the
//! next stop. Painting, the caret, selection, hit testing and wrapping all read
//! the glyph positions, so they agree without knowing about tabs.

use super::{LineLayout, ShapedLine, TextRun, WindowTextSystem};
use crate::{Pixels, SharedString, px};
use std::sync::Arc;

/// Stops every `columns` spaces, counted from the start of the source line.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TabStops {
    /// Advance of a space in the font of the line.
    pub space: Pixels,
    /// Spaces between two stops.
    pub columns: usize,
    /// Advance of the source line before the shaped text: the rows above of a
    /// soft-wrapped line.
    pub start: Pixels,
}

impl TabStops {
    /// Stops for text that begins the source line.
    pub fn new(space: Pixels, columns: usize) -> Self {
        Self {
            space,
            columns,
            start: px(0.),
        }
    }

    /// The same stops for text that begins `advance` further on.
    pub fn after(mut self, advance: Pixels) -> Self {
        self.start += advance;
        self
    }

    fn step(&self) -> f32 {
        self.space.as_f32() * self.columns as f32
    }

    /// Only the place between two stops matters; rows that agree on it share
    /// a cached layout.
    fn normalized(mut self) -> Self {
        self.start = px(self.start.as_f32().rem_euclid(self.step()));
        self
    }

    /// The stop a tab at `x` leads to. A stop closer than half a space is
    /// passed over: rounding or a glyph of a fallback font put the tab there,
    /// and it would not separate anything.
    fn next(&self, x: Pixels) -> Pixels {
        let (step, at) = (self.step(), (self.start + x).as_f32());
        let mut stop = ((at / step).floor() + 1.) * step;
        if stop - at < self.space.as_f32() * 0.5 {
            stop += step;
        }
        px(stop) - self.start
    }

    /// Move the glyphs of `text`, shaped with a space for each tab.
    fn place(&self, layout: &mut LineLayout, text: &str) {
        let mut shift = px(0.);
        let mut stop = None;
        for glyph in layout.runs.iter_mut().flat_map(|run| &mut run.glyphs) {
            if let Some(stop) = stop.take() {
                shift = stop - glyph.position.x;
            }
            glyph.position.x += shift;
            if text.as_bytes().get(glyph.index) == Some(&b'\t') {
                stop = Some(self.next(glyph.position.x));
            }
        }
        layout.width = stop.unwrap_or(layout.width + shift);
    }
}

impl WindowTextSystem {
    /// [`Self::layout_line`] with tabs that reach their stops.
    pub fn layout_line_tabbed(
        &self,
        text: &str,
        font_size: Pixels,
        runs: &[TextRun],
        tabs: TabStops,
    ) -> Arc<LineLayout> {
        if !text.contains('\t') || tabs.step() <= 0. {
            return self.layout_line(text, font_size, runs, None);
        }
        let mut font_runs = self.font_runs_pool.lock().pop().unwrap_or_default();
        font_runs.clear();
        self.fill_font_runs(runs, font_size, &mut font_runs);
        let text = self.no_break_hyphens(text, &font_runs);
        let tabs = tabs.normalized();
        let layout = self.line_layout_cache.layout_line_with(
            &SharedString::new(&*text),
            font_size,
            &font_runs,
            None,
            None,
            px(0.),
            Some(tabs),
            |text, platform| {
                let spaced = text.replace('\t', " ");
                let mut layout = platform.layout_line(&spaced, font_size, &font_runs);
                tabs.place(&mut layout, text);
                layout
            },
        );
        self.font_runs_pool.lock().push(font_runs);
        layout
    }

    /// [`Self::shape_line`] with tabs that reach their stops.
    pub fn shape_line_tabbed(
        &self,
        text: SharedString,
        font_size: Pixels,
        runs: &[TextRun],
        tabs: TabStops,
    ) -> ShapedLine {
        ShapedLine {
            layout: self.layout_line_tabbed(&text, font_size, runs, tabs),
            decoration_runs: super::decoration_runs(runs),
            text,
        }
    }
}

#[cfg(test)]
#[path = "tabs_tests.rs"]
mod tests;
