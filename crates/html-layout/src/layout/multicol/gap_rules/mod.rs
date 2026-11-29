//! Правила промежутков колонок (`column-rule`, `*-rule`).

use crate::dom::Element;
use crate::layout::options::RenderOpts;
use crate::style::computed::{Computed, Display};
use crate::style::values::value::Len;
mod children;
mod items;
mod layout_spec;
mod spec;
pub(crate) use items::GapBuffer;
pub use items::{MulticolGaps, gap_item_probe};
pub use spec::{GapAxisRule, GapLayout, GapRuleSpec};
pub type GapItems = std::rc::Rc<std::cell::RefCell<GapBuffer>>;
pub(crate) use children::decorated_children;
pub use children::prepare_children;
use layout_spec::gap_rule_layout;

/// Пробельный текстовый узел: в подсчёте детей он не участвует.
/// Правила линеек промежутков (css-gaps-1) контейнера — `None`, когда ни
/// одна линейка не задана. Длины (`em`) сводятся в точки здесь: слой знает
/// только геометрию. Цвет по умолчанию — `currentcolor`, ширина — `medium`.
pub(crate) fn gap_rule_spec(
    e: &Element,
    merged: &Computed,
    opts: &RenderOpts,
) -> Option<crate::layout::multicol::gap_rules::GapRuleSpec> {
    use crate::layout::multicol::gap_rules::GapAxisRule;
    use crate::style::computed::{GapInset, GapList};
    if !matches!(
        merged.reset_box_layout.display,
        Some(Display::Flex)
            | Some(Display::InlineFlex)
            | Some(Display::Grid)
            | Some(Display::InlineGrid)
            | Some(Display::GridLanes)
    ) {
        return None;
    }
    let size = match merged.inh.font.font_size {
        Some(Len::Px(v)) => v,
        _ => opts.base_size(),
    };
    let px = |l: &Len| match l {
        Len::Px(v) => *v,
        Len::Em(k) => k * size,
        _ => 3.0,
    };
    let fallback = merged
        .inh
        .ui
        .color
        .unwrap_or(crate::style::values::value::Color {
            r: 0.0,
            g: 0.0,
            b: 0.0,
            a: 1.0,
        });
    let s = &*e.style.used();
    let axis = |column: bool| -> GapAxisRule {
        let (vis, w, c, ws, ss, cs, brk, inset, visibility) = if column {
            (
                s.reset_fragmentation.column_rule_visible,
                &s.reset_fragmentation.column_rule_width,
                &s.reset_fragmentation.column_rule_color,
                &s.reset_fragmentation.column_rule_widths,
                &s.reset_fragmentation.column_rule_styles,
                &s.reset_fragmentation.column_rule_colors,
                s.reset_fragmentation.column_rule_break,
                s.reset_fragmentation.column_rule_inset,
                s.reset_fragmentation.column_rule_visibility,
            )
        } else {
            (
                s.reset_fragmentation.row_rule_visible,
                &s.reset_fragmentation.row_rule_width,
                &s.reset_fragmentation.row_rule_color,
                &s.reset_fragmentation.row_rule_widths,
                &s.reset_fragmentation.row_rule_styles,
                &s.reset_fragmentation.row_rule_colors,
                s.reset_fragmentation.row_rule_break,
                s.reset_fragmentation.row_rule_inset,
                s.reset_fragmentation.row_rule_visibility,
            )
        };
        let styles = ss
            .clone()
            .unwrap_or_else(|| GapList::single(vis == Some(true)));
        let widths = ws
            .as_ref()
            .map(|l| l.map(px))
            .unwrap_or_else(|| GapList::single(w.as_ref().map(px).unwrap_or(3.0)));
        let colors = cs
            .as_ref()
            .map(|l| l.map(|c| c.resolve(fallback)))
            .unwrap_or_else(|| GapList::single(c.resolve(fallback)));
        let inset = inset
            .unwrap_or([GapInset::Len(Len::Px(0.0)); 4])
            .map(|i| match i {
                GapInset::Len(Len::Em(k)) => GapInset::Len(Len::Px(k * size)),
                other => other,
            });
        GapAxisRule {
            widths,
            colors,
            styles,
            brk: brk.unwrap_or(1),
            inset,
            visibility: visibility.unwrap_or(0),
            double: if column {
                s.reset_fragmentation.column_rule_double
            } else {
                s.reset_fragmentation.row_rule_double
            },
            kinds: if column {
                &s.reset_fragmentation.column_rule_kinds
            } else {
                &s.reset_fragmentation.row_rule_kinds
            }
            .clone()
            .unwrap_or(crate::style::computed::GapList::single(0)),
        }
    };
    let col = axis(true);
    let row = axis(false);
    if !col.styles.any(|v| *v) && !row.styles.any(|v| *v) {
        return None;
    }
    // Invisible rules still supply their computed width at junctions (CSS Gaps).
    gap_rule_layout(merged, size, s, Some(col), Some(row))
}

/// Линейки промежутков многоколоночника (css-gaps-1 §gap-multicol:
/// «A column gap is the gutter between adjacent column boxes … A row gap is
/// the gutter between the rows of column boxes established by
/// column-height»; «column gaps in multicol containers do not overlap row
/// gaps, similar to flex»). Геометрия — строки гибкого контейнера: колонки
/// ряда — элементы строки, ряды разделены сквозным `row-gap`; сами
/// прямоугольники кладёт `ColumnStack::prepaint`. `gap_rule_spec` гейтится
/// `display`, поэтому стиль линеек берётся через пробу с `display: flex`:
/// правила осей общие, а вид укладки и зазоры задаются здесь.
/// `column-rule-break: normal` у multicol = `intersection`, `row-rule-break:
/// normal` = `none` (§break) — колонки рвутся в зазоре ряда, ряды идут
/// сквозь (эталоны `multicol-gap-decorations-001/024`).
pub(super) fn multicol_gap_rule_spec(
    e: &Element,
    merged: &Computed,
    opts: &RenderOpts,
    column_gap: f32,
    row_gap: f32,
) -> Option<crate::layout::multicol::gap_rules::GapRuleSpec> {
    let mut probe = merged.clone();
    probe.reset_box_layout.display = Some(Display::Flex);
    let mut spec = gap_rule_spec(e, &probe, opts)?;
    let vertical = spec.vertical;
    spec.kind = crate::layout::multicol::gap_rules::GapLayout::Multicol;
    if let Some(c) = spec.col.as_mut()
        && c.brk == 1
    {
        c.brk = 2;
    }
    if let Some(r) = spec.row.as_mut()
        && r.brk == 1
    {
        r.brk = 0;
    }
    // Многоколонник: протяжённость — по колонкам стопки, как прежде.
    spec.lines_extent = 0;
    spec.gap_x = Some(if vertical { row_gap } else { column_gap });
    spec.gap_y = Some(if vertical { column_gap } else { row_gap });
    Some(spec)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dom::Node;

    fn host(nodes: &[Node]) -> &Element {
        fn find(nodes: &[Node]) -> Option<&Element> {
            nodes.iter().find_map(|node| match node {
                Node::Element(e) if e.tag == "div" => Some(e),
                Node::Element(e) => find(&e.children),
                _ => None,
            })
        }
        find(nodes).expect("authored multicol")
    }

    #[test]
    fn multicol_basic_rules_preserve_styles_in_every_writing_mode() {
        let opts = RenderOpts {
            text: Default::default(),
            viewport: (800.0, 600.0),
            normal_line_height: 1.2,
            cx: Default::default(),
            frag: Default::default(),
        };
        for mode in ["horizontal-tb", "vertical-rl", "vertical-lr"] {
            for (style, kind) in [("solid", 0), ("dashed", 1), ("dotted", 2), ("double", 3)] {
                for brk in ["", "column-rule-break:intersection"] {
                    let nodes = crate::document::parsed::parse(
                        &format!(
                            "<div style='writing-mode:{mode};columns:3;column-rule:6px {style} red;{brk}'></div>"
                        ),
                        "",
                    );
                    let e = host(&nodes);
                    let spec = multicol_gap_rule_spec(e, &e.style.used(), &opts, 12.5, 0.0)
                        .expect("visible basic decoration");
                    assert_eq!(spec.kind, GapLayout::Multicol);
                    assert_eq!(spec.vertical, mode != "horizontal-tb");
                    let col = spec.col.expect("column rule");
                    assert_eq!(col.kinds.at(0, 2), Some(kind));
                    assert_eq!(col.widths.at(0, 2), Some(6.0));
                    assert_eq!(col.brk, 2);
                    assert_eq!(col.styles.at(0, 2), Some(true));
                }
            }
        }
    }
}
