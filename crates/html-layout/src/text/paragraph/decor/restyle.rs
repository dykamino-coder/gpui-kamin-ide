//! A paint-only change of an inline element's text decoration in a kept
//! paragraph: its decorated runs made again from the element's new values,
//! as a fresh build makes them (`decor::host` paints them into their runs).

use super::*;
use crate::style::computed::ResetTextBox;
use crate::text::inline::spans::decor::plain_decor;
use crate::text::inline::{PieceStyle, decor_spans};
use std::ops::Range;

impl Paragraph {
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
        // Lines of the text system paint only without decorated runs
        // (`selection_runs` strips them otherwise).
        let own_lines = self.decor_spans.is_empty()
            && self
                .runs
                .iter()
                .any(|r| r.underline.is_some() || r.strikethrough.is_some());
        let source = self
            .decor_host
            .source
            .as_mut()
            .ok_or("the paragraph keeps no decorated pieces")?;
        if source.paint.selected.get() {
            return Err("its last paint showed a selection");
        }
        if own_lines || self.vertical || node == 0 {
            return Err("vertical text or text-system underlines");
        }
        let inside = |n: u64| n == node || inner.binary_search(&n).is_ok();
        let mut own: Option<u32> = None;
        // Atoms and plain text (`ATOM`, `PLAIN`) keep no style.
        for p in &source.pieces {
            match source.styles.get(p.style as usize) {
                Some(s) if s.node == node => {}
                _ => continue,
            }
            match own {
                Some(s) if s == p.style => {}
                Some(_) => return Err("the element's text has several styles"),
                None => own = Some(p.style),
            }
        }
        let own = own.ok_or("the element has no text of its own here")? as usize;
        let style = &source.styles[own];
        if !style.inline(source.owner) {
            return Err("a piece of the element keeps no style");
        }
        let new = style
            .to_box()
            .redecorated(text, vcx)
            .ok_or("its decorations list is ambiguous or its font size relative")?;
        // The element's list leads the list of each inline descendant
        // (`cascade::inherit::decorate`): the descendants take the new one
        // before their own lines.
        let (old, now) = (style.decors.clone(), PieceStyle::of(&new));
        let mut styles = source.styles.clone();
        let mut changed = vec![false; styles.len()];
        for (i, s) in source.styles.iter().enumerate() {
            if !inside(s.node) {
                continue;
            }
            if !s.inline(source.owner) {
                return Err("a piece of the element keeps no style");
            }
            styles[i] = if i == own {
                now.clone()
            } else {
                let tail = s
                    .decors
                    .strip_prefix(&old[..])
                    .ok_or("a descendant's decorations do not lead with the element's")?;
                let decors: Vec<_> = now.decors.iter().chain(tail).cloned().collect();
                s.with_decors(decors.into())
            };
            changed[i] = true;
        }
        let lines: Vec<(bool, bool)> = styles.iter().map(PieceStyle::lines).collect();
        let mut ranges: Vec<(Range<usize>, (bool, bool))> = Vec::new();
        let mut at = 0;
        for p in &source.pieces {
            let range = at..at + p.len as usize;
            at = range.end;
            if changed.get(p.style as usize) == Some(&true) {
                ranges.push((range, lines[p.style as usize]));
            }
        }
        // The runs of the element carry its lines as a fresh build gives
        // them (`inline::runs`); a run across its edge is another style.
        let mut run_lines = Vec::new();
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
                Some((_, (under, through))) if run.len != 0 => {
                    run_lines.push((i, *under, *through))
                }
                None if meets => return Err("a text run crosses the element's edge"),
                _ => {}
            }
        }
        let ranges: Vec<Range<usize>> = ranges.into_iter().map(|(r, _)| r).collect();
        let spans = {
            let spans = decor_spans(&source.pieces, &styles, &source.base, vcx);
            let plain = |s: &[DecorSpan]| {
                s.iter()
                    .flat_map(|s| &s.items)
                    .all(|i| plain_decor(&i.decor))
            };
            if !plain(&spans) || !plain(&self.decor_spans) {
                return Err("a decoration is patterned or inset");
            }
            source.styles = styles;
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
        for (i, under, through) in run_lines {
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
        self.refresh_prepared_decorations();
        (lo < hi).then_some(lo..hi).ok_or("the element has no text")
    }

    /// The inline elements whose text this paragraph keeps decorations of
    /// (`restyle_decorations`).
    pub(crate) fn decorated_nodes(&self) -> impl Iterator<Item = u64> + '_ {
        self.decor_host.source.iter().flat_map(|s| {
            let owner = s.owner;
            s.styles
                .iter()
                .filter(move |st| st.inline(owner))
                .map(|st| st.node)
        })
    }
}
