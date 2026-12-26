//! Pseudo-element layers of an element at the walk: `::first-letter`,
//! `::first-line`, `::marker`. Dynamic states (`:hover`, …) are no layer:
//! they are matched in the base cascade from the document's element states
//! and change through a restyle (`values::element_states`).
//! The first-letter and first-line layers are a copy of the base style with
//! their rules applied; the variants without a base are
//! `first_letter_own`/`first_line_own`. `::marker` takes only its own
//! declarations over the marker defaults (css-lists-3 §3.1.1), no copy of the
//! `<li>` style; `walk` folds its `content` after the item number is taken.

use super::initial_pseudos;
use crate::style::cascade::vars::CascadeCx;
use crate::style::computed::{Computed, Display};
use crate::style::css::{DeclBlock, Rule, VarMap};
use crate::style::select::matching::matches_ignoring_pseudo;
use crate::style::select::{Ancestor, Sibs};
use crate::values::ValueCx;

pub(super) type PseudoLayers = (
    Option<Box<Computed>>,
    Option<Box<Computed>>,
    Option<Box<Computed>>,
);

#[allow(clippy::too_many_arguments)]
pub(super) fn pseudo_styles(
    style: &mut Computed,
    tag: &str,
    scope: &crate::dom::shadow::Scope,
    indices: &[usize],
    vars: &VarMap,
    me: &Ancestor,
    path: &[Ancestor],
    sibs: Sibs,
    vcx: ValueCx<'_>,
) -> PseudoLayers {
    let rules: Vec<&Rule> = indices.iter().map(|&i| &scope.rules[i]).collect();
    // Псевдоэлементы первой буквы и первой строки — тем же слоем
    // поверх базового стиля: они меняют начертание куска, а не блок.
    let layer =
        |name, base| initial_pseudos::resolve(name, &rules, vars, &me, path, sibs, base, vcx);
    let first_letter = layer("first-letter", Some(&style)).map(Box::new);
    let first_line = layer("first-line", Some(&style)).map(Box::new);
    let first_line_own = layer("first-line", None).map(Box::new);
    let first_letter_own = layer("first-letter", None).map(Box::new);
    if first_letter_own.is_some() || style.reset_text_box.first_letter_own.is_some() {
        style.reset_text_box.first_letter_own = first_letter_own;
    }
    if first_line_own.is_some() || style.reset_text_box.first_line_own.is_some() {
        style.reset_text_box.first_line_own = first_line_own;
    }
    // `::marker` — НЕ копией стиля хозяина, как первая буква, а
    // ТОЛЬКО своими объявлениями поверх таблицы агента: копия
    // протащила бы в маркер рамку, поля и размеры самого `<li>`.
    // CSS Lists 3 §3.1.1 gives marker text its own transform default,
    // including when no author ::marker rule matches.
    // Сворачивается ниже, ПОСЛЕ снятия номера пункта:
    // `counter(list-item)` в его `content` обязан видеть своё
    // значение.
    let marker_layer = {
        let found: Vec<&Rule> = rules
            .iter()
            .copied()
            .filter(|r| r.sel.pseudo.as_deref() == Some("marker"))
            .filter(|r| matches_ignoring_pseudo(&r.sel, &me, path, sibs))
            .collect();
        (!found.is_empty()
            || tag == "li"
            || style.reset_box_layout.display == Some(Display::ListItem))
        .then(|| {
            // CSS Lists 3 marker UA style preserves spaces and tab characters.
            let mut m = {
                // The document's initial groups, not new ones: a marker without
                // rules of its own keeps no group copies.
                let mut with_inherited = vcx.doc.initial_style();
                with_inherited.inh.text_flow.keep_spaces = Some(true);
                with_inherited.inh.text_flow.preserve_newlines = Some(true);
                with_inherited.inh.text_flow.nowrap = Some(true);
                with_inherited.inh.text_flow.text_transform =
                    Some(crate::style::computed::TextTransform::None);
                with_inherited
            };
            if !found.is_empty() {
                m.reset_cascade.bidi_isolate = Some(true);
            }
            m.cascade_onto(&found, &DeclBlock::new(), vars, CascadeCx::NONE, vcx);
            m.share_unchanged(vcx.doc.initial_style_ref());
            Box::new(m)
        })
    };

    (first_letter, first_line, marker_layer)
}
