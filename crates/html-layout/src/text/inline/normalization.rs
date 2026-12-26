//! CSS Text normalization before shaping, shared by retained IFC and the adapter.

use super::{
    bidi_format, breakable, text_case,
    whitespace::{wide_cjk, wide_punct},
};
use crate::style::computed::{Computed, TextTransform};
use std::string::String;

/// Inputs read by node-local normalization; paint, fonts and available size are absent.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Inputs {
    preserve_newlines: Option<bool>,
    keep_spaces: Option<bool>,
    text_transform: Option<TextTransform>,
    text_transform_flags: u8,
    lang: Option<String>,
    hyphenate: Option<bool>,
    break_after_spaces: Option<bool>,
    keep_all: Option<bool>,
    break_anywhere: Option<bool>,
    break_anywhere_strict: Option<bool>,
    ruby_suppress_breaks: bool,
    owned_breaks: bool,
}

impl Inputs {
    #[cfg(feature = "heap-report")]
    pub(crate) fn flow_heap_size(&self, ops: &mut kamin_heap::Ops) -> usize {
        kamin_heap::HeapSize::heap_size(&self.lang, ops)
    }

    /// `suppress_breaks`: forced breaks become spaces (`TreeFacts::ruby_suppress_breaks`).
    pub(crate) fn matches(&self, style: &Computed, suppress_breaks: bool) -> bool {
        let flow = &style.inh.text_flow;
        self.preserve_newlines == flow.preserve_newlines
            && self.keep_spaces == flow.keep_spaces
            && self.text_transform == flow.text_transform
            && self.text_transform_flags == flow.text_transform_flags
            && self.lang == flow.lang
            && self.hyphenate == flow.hyphenate
            && self.break_after_spaces == flow.break_after_spaces
            && self.keep_all == flow.keep_all
            && self.break_anywhere == flow.break_anywhere
            && self.break_anywhere_strict == flow.break_anywhere_strict
            && self.ruby_suppress_breaks == suppress_breaks
            && self.owned_breaks == crate::text::paragraph::rules(style).is_some()
    }

    pub(crate) fn of(style: &Computed, suppress_breaks: bool) -> Self {
        let flow = &style.inh.text_flow;
        Self {
            preserve_newlines: flow.preserve_newlines,
            keep_spaces: flow.keep_spaces,
            text_transform: flow.text_transform,
            text_transform_flags: flow.text_transform_flags,
            lang: flow.lang.clone(),
            hyphenate: flow.hyphenate,
            break_after_spaces: flow.break_after_spaces,
            keep_all: flow.keep_all,
            break_anywhere: flow.break_anywhere,
            break_anywhere_strict: flow.break_anywhere_strict,
            ruby_suppress_breaks: suppress_breaks,
            owned_breaks: crate::text::paragraph::rules(style).is_some(),
        }
    }
}

/// Prepare raw input before mixing it with forced breaks from `<br>`.
/// Source CR is always a space (CSS Text 3 §4.1), leaving CR available
/// internally for a collapsible segment break. LF always means a forced break.
pub(crate) fn source(raw: &str, style: &Computed, suppress: bool) -> String {
    let preserve = style.inh.text_flow.preserve_newlines == Some(true);
    if !raw.contains(['\r', '\n']) {
        return raw.to_owned();
    }
    raw.chars()
        .map(|c| match c {
            '\r' => ' ',
            '\n' if suppress => ' ',
            '\n' if !preserve => '\r',
            _ => c,
        })
        .collect()
}

#[derive(Default)]
pub(crate) struct Normalizer<'a> {
    before: Option<char>,
    pending: Option<(&'a mut String, usize)>,
    segment_break: bool,
}

impl<'a> Normalizer<'a> {
    pub(crate) fn atom(&mut self) {
        self.finish();
        *self = Self::default();
    }

    /// An atom or the end of the flow is opaque. The left neighbour
    /// alone can still suppress a segment break.
    pub(crate) fn finish(&mut self) {
        if let Some((text, at)) = self.pending.take()
            && self.discard(None)
        {
            text.remove(at);
        }
    }

    fn discard(&self, after: Option<char>) -> bool {
        after == Some('\n')
            || self.segment_break
                && (self.before.is_some_and(wide_cjk) && after.is_some_and(wide_cjk)
                    || [self.before, after]
                        .into_iter()
                        .flatten()
                        .any(|c| wide_punct(c) || c == '\u{200b}'))
    }

    fn remove(&mut self, local: &mut Option<usize>, out: &mut String) {
        if let Some((text, at)) = self.pending.take() {
            text.remove(at);
        } else if let Some(at) = local.take() {
            out.remove(at);
        }
    }

    pub(crate) fn text(&mut self, text: &'a mut String, keep: bool) {
        if !text.contains([' ', '\t', '\r', '\n']) && self.pending.is_none() {
            if let Some(last) = text.chars().rev().find(|c| !bidi_format(*c)) {
                self.before = Some(last);
                self.segment_break = false;
            }
            return;
        }
        let mut local = None;
        let mut out = String::with_capacity(text.len());
        for ch in text.chars() {
            if bidi_format(ch) {
                out.push(ch);
                continue;
            }
            if !keep && matches!(ch, ' ' | '\t' | '\r') {
                // CSS Text 3 §4.1.1 removes adjacent spaces before transforming
                // a break. The first LF therefore owns the replacement space.
                if ch == '\r' && !self.segment_break {
                    self.remove(&mut local, &mut out);
                    self.segment_break = true;
                }
                if local.is_none() && self.pending.is_none() && self.before != Some('\n') {
                    local = Some(out.len());
                    out.push(' ');
                }
                continue;
            }
            if local.is_some() || self.pending.is_some() {
                if self.discard(Some(ch)) {
                    self.remove(&mut local, &mut out);
                }
                local = None;
                self.pending = None;
            }
            self.segment_break = false;
            self.before = Some(ch);
            out.push(ch);
        }
        *text = out;
        if let Some(at) = local {
            self.pending = Some((text, at));
        }
    }
}

#[derive(Default)]
pub(crate) struct Transform(text_case::Context);

impl Transform {
    pub(crate) fn boundary(&mut self) {
        self.0.boundary();
    }
    pub(crate) fn text(&mut self, text: &str, style: &Computed) -> String {
        breakable(&text_case::transform(text, style, &mut self.0), style)
    }
}

#[cfg(test)]
pub(super) fn normalize_spaces(raw: &str) -> String {
    let mut text = source(raw, &Computed::default(), false);
    let mut flow = Normalizer::default();
    flow.text(&mut text, false);
    flow.finish();
    text
}
