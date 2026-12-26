//! Actual CSS Text inputs of inline descendants, independent of paint and line width.

use crate::dom::BoxId;
use crate::style::computed::Computed;
use crate::text::inline::normalization::Inputs;
use std::{collections::HashMap, rc::Rc};

pub(super) type Styles = HashMap<BoxId, (Rc<Computed>, bool)>;

pub(super) fn matches(dependencies: &[(BoxId, Inputs)], styles: &Styles) -> bool {
    dependencies.iter().all(|(id, input)| {
        styles.get(id).is_some_and(|(style, ready)| {
            *ready && input.matches(style, style.reset_text_box.ruby_suppress_breaks)
        })
    })
}

pub(super) fn input<'a>(
    owner: BoxId,
    id: BoxId,
    root: &'a Computed,
    styles: &'a Styles,
    dependencies: &mut Vec<(BoxId, Inputs)>,
) -> Option<&'a Computed> {
    if id == owner {
        return Some(root);
    }
    let (style, ready) = styles.get(&id)?;
    if !ready {
        return None;
    }
    if dependencies.last().is_none_or(|(last, _)| *last != id) {
        dependencies.push((
            id,
            Inputs::of(style, style.reset_text_box.ruby_suppress_breaks),
        ));
    }
    Some(style)
}

/// Publish byte ranges only after every pending segment break is resolved.
pub(super) fn normalize(
    source: &super::InlineContent,
    mut runs: Vec<(String, &Computed)>,
) -> (String, Vec<super::inline::Item>) {
    use super::inline::{self, Item, ItemKind};
    use crate::text::inline::normalization::{Normalizer, Transform};
    let (mut text, mut items) = (
        String::with_capacity(source.text().len()),
        Vec::with_capacity(source.items().len()),
    );
    let mut normalizer = Normalizer::default();
    for (raw, input) in &mut runs {
        normalizer.text(raw, input.inh.text_flow.keep_spaces == Some(true));
    }
    normalizer.finish();
    let mut transform = Transform::default();
    let mut runs = runs.into_iter();
    for item in source.items() {
        if item.kind.text_range().is_none() {
            items.push(item.clone());
            continue;
        }
        let (raw, input) = runs.next().expect("one run per text item");
        let run = transform.text(&raw, input);
        let start = inline::offset(text.len());
        text.push_str(&run);
        items.push(Item {
            box_id: item.box_id,
            kind: ItemKind::Text {
                start,
                end: inline::offset(text.len()),
            },
        });
    }
    (text, items)
}
