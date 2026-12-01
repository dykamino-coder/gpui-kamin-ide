//! Layout key of a paragraph's measured leaf (`gpui::Window::set_next_layout_key`).
//!
//! The window's frame tree keeps a measured leaf across frames when the new
//! request has the key of a previous one, and with the leaf its layout cache:
//! the line splits of an unchanged paragraph are not measured again on a
//! resize whose constraints reach it unchanged. The key therefore covers
//! every input of the measure probe (`request_layout_impl`). A paragraph whose
//! probe also reads state shared with other elements or bound later (atoms
//! without layout stamps, overlays, ruby, fragments, clamps, fitting,
//! vertical or rotated text) has no key and is measured in every frame.

use crate::text::paragraph::{AtomAlign, Paragraph};
use std::hash::{BuildHasher, Hash, Hasher};

/// The key's hasher: deterministic across frames and of hash-table quality,
/// several times cheaper per write than SipHash on the many small values of a
/// paragraph.
type KeyHasher = foldhash::quality::FoldHasher<'static>;

/// Formatter sink that feeds the hasher without building a string.
struct Sink<'a>(&'a mut KeyHasher);

impl std::fmt::Write for Sink<'_> {
    fn write_str(&mut self, s: &str) -> std::fmt::Result {
        self.0.write(s.as_bytes());
        Ok(())
    }
}

impl Paragraph {
    /// Key of everything the measure probe reads, or `None` when the probe
    /// reads state a key cannot see. Atoms enter by the stamps of their
    /// layout roots: their sizes are in `atom_boxes`/`letter_spans`, and their
    /// shrink-to-fit widths come from memos of those unchanged subtrees.
    pub(super) fn layout_key(&self, window: &mut gpui::Window) -> Option<u64> {
        // The journal counts the keys made and, for a leaf left without one
        // (measured again in every frame), the first input a key cannot see.
        const CACHE: &str = "paragraph.layout_key";
        if let Some(reason) = self.unkeyable() {
            crate::why::cache_miss(CACHE, reason, String::new);
            return None;
        }
        let mut hasher = foldhash::quality::FixedState::default().build_hasher();
        self.text.as_ref().hash(&mut hasher);
        // Lists that grow with the atoms (one spacer span, one box and style
        // runs per atom) are hashed by their bits: formatting them made the
        // key cost microseconds per atom on pages with tens of thousands of
        // atoms. Float bits are at least as exact as round-trip `Debug`.
        for slot in &self.atoms {
            let stamp = slot.root.get().and_then(|root| window.layout_stamp(root));
            let Some(stamp) = stamp else {
                crate::why::cache_miss(CACHE, "atom_unstamped", String::new);
                return None;
            };
            stamp.hash(&mut hasher);
        }
        for b in &self.atom_boxes {
            b.at.hash(&mut hasher);
            for v in [b.h, b.base, b.drop, b.over, b.under, b.shift] {
                v.to_bits().hash(&mut hasher);
            }
            match b.align {
                AtomAlign::Shift(v) => (0u8, v.to_bits()).hash(&mut hasher),
                AtomAlign::Middle => 1u8.hash(&mut hasher),
                AtomAlign::TextTop => 2u8.hash(&mut hasher),
                AtomAlign::TextBottom => 3u8.hash(&mut hasher),
                AtomAlign::Top => 4u8.hash(&mut hasher),
                AtomAlign::Bottom => 5u8.hash(&mut hasher),
            }
        }
        for spans in [
            &self.word_spans,
            &self.letter_spans,
            &self.shift_spans,
            &self.lh_spans,
        ] {
            spans.len().hash(&mut hasher);
            for (range, v) in spans {
                (range.start, range.end, f32::from(*v).to_bits()).hash(&mut hasher);
            }
        }
        // Style runs split at every atom spacer as well.
        self.runs.len().hash(&mut hasher);
        let px = |v: gpui::Pixels| f32::from(v).to_bits();
        let mut prev: Option<&gpui::TextRun> = None;
        for run in &self.runs {
            run.len.hash(&mut hasher);
            // Runs split at atoms repeat their style: an equal style enters as
            // one marker, not as its font again.
            let same = prev.is_some_and(|p| same_style(p, run));
            prev = Some(run);
            same.hash(&mut hasher);
            if same {
                continue;
            }
            // Exhaustive: a new run field must be added to the key, or named
            // here as one the probe does not read.
            let gpui::TextRun {
                len: _,
                font,
                // Paint only: glyph and run background colours give no
                // advance, line break or baseline (`same_style`).
                color: _,
                background_color: _,
                font_size,
                background_pad,
                background_radius,
                background_border,
                background_line_gap,
                background_owner: _,
                underline,
                strikethrough,
            } = run;
            font.hash(&mut hasher);
            (
                font_size.map(px),
                background_pad.map(px),
                px(*background_radius),
            )
                .hash(&mut hasher);
            background_border
                .map(|(color, widths)| (color, widths.map(px)))
                .hash(&mut hasher);
            (background_line_gap, underline, strikethrough).hash(&mut hasher);
        }
        self.run_metrics.len().hash(&mut hasher);
        for &(a, b) in &self.run_metrics {
            (a.to_bits(), b.to_bits()).hash(&mut hasher);
        }
        self.spans.hash(&mut hasher);
        // `Debug` of these values is exact (floats print round-trip).
        std::fmt::write(
            &mut Sink(&mut hasher),
            format_args!(
                "{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}|{:?}",
                self.font_size,
                self.line_height,
                self.align,
                self.wrap,
                self.clamp_force,
                self.clamp_tag,
                self.tab_stop,
                self.indent,
                self.hanging,
                self.flow,
                self.first_strut,
                (self.strut, self.strut_box),
                (self.lines_reversed, self.ruby_trim),
            ),
        )
        .ok()?;
        crate::why::cache_hit(CACHE);
        Some(hasher.finish())
    }

    /// The first state outside the paragraph's own values and atoms that
    /// the probe reads, if any (then the paragraph has no key).
    fn unkeyable(&self) -> Option<&'static str> {
        let reads = [
            (!self.overlays.is_empty(), "overlays"),
            (self.atom_boxes.len() != self.atoms.len(), "atom_boxes"),
            (self.ruby_base_sink.is_some(), "ruby_base_sink"),
            (self.ruby_layers.is_some(), "ruby_layers"),
            (self.ruby_unit, "ruby_unit"),
            (self.ruby_justify, "ruby_justify"),
            (self.fragment.is_some(), "fragment"),
            (self.clamp_rows.is_some(), "clamp_rows"),
            (self.clamp.is_some(), "clamp"),
            (self.fit.is_some(), "fit"),
            (self.inline_measure.is_some(), "inline_measure"),
            (self.vertical, "vertical"),
            (self.vertical_inline.is_some(), "vertical_inline"),
            (self.ortho_limit.is_some(), "ortho_limit"),
            (self.paint_context.is_rotated(), "rotated"),
            (!self.spacers.is_empty(), "spacers"),
            (!self.spacer_edges.is_empty(), "spacer_edges"),
            (!self.box_extents.is_empty(), "box_extents"),
            (!self.emph_spans.is_empty(), "emph_spans"),
            (!self.box_spans.is_empty(), "box_spans"),
            (!self.edge_spans.is_empty(), "edge_spans"),
        ];
        reads
            .into_iter()
            .find_map(|(read, name)| read.then_some(name))
    }
}

/// Whether two runs measure alike: they differ only in length and in the
/// colours of their glyphs and background, which the probe does not read. A
/// recoloured paragraph (`color` inherited from a restyled ancestor, Blink
/// `StyleDifference::NeedsPaintInvalidation`, Gecko `nsChangeHint_RepaintFrame`)
/// keeps its key, so its measured leaf, the leaf's cached line splits and every
/// ancestor of an unchanged subtree are claimed: the frame lays out nothing.
/// The paint reads the colours from the new runs.
fn same_style(a: &gpui::TextRun, b: &gpui::TextRun) -> bool {
    // Exhaustive: a new run field must be compared too.
    let gpui::TextRun {
        len: _,
        font,
        color: _,
        background_color: _,
        font_size,
        background_pad,
        background_radius,
        background_border,
        background_line_gap,
        background_owner: _,
        underline,
        strikethrough,
    } = a;
    *font == b.font
        && *font_size == b.font_size
        && *background_pad == b.background_pad
        && *background_radius == b.background_radius
        && *background_border == b.background_border
        && *background_line_gap == b.background_line_gap
        && *underline == b.underline
        && *strikethrough == b.strikethrough
}

#[cfg(test)]
mod tests {
    use super::same_style;

    #[test]
    fn runs_that_differ_only_in_length_and_colours_share_a_style() {
        let a = gpui::TextRun {
            len: 3,
            ..Default::default()
        };
        let b = gpui::TextRun {
            len: 5,
            ..a.clone()
        };
        assert!(same_style(&a, &b));
        let c = gpui::TextRun {
            color: gpui::hsla(0.5, 0.5, 0.5, 1.0),
            background_color: Some(gpui::hsla(0.1, 0.5, 0.5, 1.0)),
            ..b.clone()
        };
        assert!(same_style(&b, &c), "colours are paint only");
        let d = gpui::TextRun {
            font_size: Some(gpui::px(20.)),
            ..b.clone()
        };
        assert!(!same_style(&b, &d));
    }
}
