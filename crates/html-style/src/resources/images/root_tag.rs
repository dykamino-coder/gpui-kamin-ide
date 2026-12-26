//! The opening tag of the root element of an SVG source, read by the XML grammar, so
//! `stroke-width` is not `width` and a `>` in a value does not end the tag.
//! Only the tag is read: a caller asks again for every paint of the picture.

use std::ops::Range;

pub struct RootTag<'a> {
    /// The end of the element's name.
    pub name_end: usize,
    /// The `>` or `/>` that ends the tag.
    pub end: usize,
    /// Each attribute: its place in the source, name and value as written.
    pub attrs: Vec<(Range<usize>, &'a str, &'a str)>,
}

impl<'a> RootTag<'a> {
    /// `None` when the source is not an SVG document or its tag is malformed.
    pub fn of(markup: &'a str) -> Option<Self> {
        let name_at = first_element(markup)? + 1;
        let ends_name = |c: char| c.is_ascii_whitespace() || matches!(c, '>' | '/');
        let name_end = name_at + markup[name_at..].find(ends_name)?;
        if markup[name_at..name_end].rsplit(':').next() != Some("svg") {
            return None;
        }
        let (mut at, mut attrs) = (name_end, Vec::new());
        loop {
            let rest = markup[at..].trim_ascii_start();
            at = markup.len() - rest.len();
            if rest.starts_with(['>', '/']) {
                return Some(Self {
                    name_end,
                    end: at,
                    attrs,
                });
            }
            let (name, value) = rest.split_once('=')?;
            let value = value.trim_ascii_start();
            let quote = value.chars().next().filter(|c| matches!(c, '"' | '\''))?;
            let from = markup.len() - value.len() + 1;
            let to = from + value[1..].find(quote)?;
            attrs.push((at..to + 1, name.trim_ascii_end(), &markup[from..to]));
            at = to + 1;
        }
    }

    pub fn attr(&self, name: &str) -> Option<&'a str> {
        let (_, _, value) = self.attrs.iter().find(|(_, own, _)| *own == name)?;
        Some(value)
    }
}

/// The `<` of the root: behind the declaration, comments and the document type.
fn first_element(markup: &str) -> Option<usize> {
    let mut at = 0;
    loop {
        at += markup[at..].find('<')?;
        let rest = &markup[at..];
        at += if rest.starts_with("<!--") {
            rest.find("-->")? + 3
        } else if rest.starts_with("<?") {
            rest.find("?>")? + 2
        } else if rest.starts_with("<!") {
            let subset = rest.find(['[', '>'])?;
            let from = match rest[subset..].starts_with('[') {
                true => subset + rest[subset..].find(']')?,
                false => subset,
            };
            from + rest[from..].find('>')? + 1
        } else {
            return Some(at);
        };
    }
}

#[cfg(test)]
mod tests {
    use super::RootTag;

    #[test]
    fn reads_whole_names_and_quoted_values() {
        let markup = "<?xml version='1.0'?><!-- <svg width='1'> --><!DOCTYPE svg [<!ENTITY a '>'>]>\
            <svg:svg data-t=\"a > b\" stroke-width='2'\n width = \"24\"/>";
        let root = RootTag::of(markup).expect("root");
        assert_eq!(root.attr("width"), Some("24"));
        assert_eq!(root.attr("stroke-width"), Some("2"));
        assert_eq!(root.attr("data-t"), Some("a > b"));
        assert_eq!(root.attr("height"), None);
        assert_eq!(&markup[root.end..], "/>");
        assert!(RootTag::of("<g><svg width='1'/></g>").is_none());
        assert!(RootTag::of("<svg width=1>").is_none());
    }
}
