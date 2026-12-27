//! Emit a complete set of instance definitions or restore authored links.

use super::super::{escape_attr, limits};
use super::{ClipIds, Element, Instances, ValueCx, write_with};

impl<'a> Instances<'a> {
    pub(in super::super) fn write_link(
        &mut self,
        e: &'a Element,
        out: &mut String,
        link: &str,
        copy: bool,
    ) {
        out.push_str(" href=\"");
        let start = out.len();
        escape_attr(link, out);
        if !copy
            && !link.is_empty()
            && let Some(original) = e.attr("href").or_else(|| e.attr("xlink:href"))
        {
            self.redirects.push((start..out.len(), original));
        }
        out.push('"');
    }

    // Generated definitions never become siblings inside an authored switch.
    pub(in super::super) fn finish(&mut self, out: &mut String, ids: &ClipIds, vcx: ValueCx<'_>) {
        self.finish_with_limit(out, ids, vcx, limits::SOURCE_BYTE_LIMIT);
    }

    pub(in super::super) fn finish_with_limit(
        &mut self,
        out: &mut String,
        ids: &ClipIds,
        vcx: ValueCx<'_>,
        limit: usize,
    ) {
        if self.pending.is_empty() {
            return;
        }
        let source = out.len();
        out.push_str("<defs>");
        while let Some((target, cx)) = self.pending.pop() {
            write_with(target, out, ids, cx, self, vcx);
            if out.len() + "</defs></svg>".len() > limit {
                self.pending.clear();
                out.truncate(source);
                // Rewrite once in document order. A reverse replace_range
                // would repeatedly shift a potentially large authored suffix.
                let old = std::mem::take(out);
                let mut prev = 0;
                for (range, original) in self.redirects.drain(..) {
                    out.push_str(&old[prev..range.start]);
                    escape_attr(original, out);
                    prev = range.end;
                }
                out.push_str(&old[prev..]);
                limits::warn(vcx);
                return;
            }
        }
        self.redirects.clear();
        out.push_str("</defs>");
    }
}
