//! Рекордер главной копии ребёнка стопки колонок: у ребёнка, чьи точки разрыва даёт
//! раскладка копии, — измеренные строки (`Paragraph`, BandFlow) и блочная стопка
//! (`flow::blocks`). Это ребёнок,
//! чью высоту меряет раскладка (`StackChild::measure`), и поддерево обычных блоков
//! (`plain_block_tree`), таблица из них (`table_tree`) или поддерево с сеткой (`grid_tree`):
//! его границы классa A, поля на разрыве, запреты, монолиты, ряды таблиц и сеток берутся из
//! разложенных border box и дорожек, а не из оценки формы.

use crate::dom::Element;
use crate::layout::fragment::ShapeCx;
use crate::layout::fragment::flow::blocks::plain_tree;
use crate::layout::fragment::flow::blocks::{BlockBox, flex_tree, grid_tree, table_tree};
use crate::layout::fragment::paginate::watch::Watched;
use crate::layout::fragment::types::{BreaksAt, StackAxis};
use crate::layout::options::RenderOpts;
use std::cell::RefCell;
use std::rc::Rc;

/// Рекордер копии и ширина её раскладки до укладки (`StackChild::breaks_w`).
/// `own_plan` — у ребёнка свой план фрагментов (клон украшений, целый или
/// рядами вложенный многоколоночник): его точки остаются у оценки.
#[allow(clippy::too_many_arguments)]
pub(super) fn recorder(
    copy: &Element,
    measured_kids: &RefCell<Vec<(u64, f32)>>,
    opts: &RenderOpts,
    col_vert: bool,
    col_rl: bool,
    line_col_w: Option<f32>,
    own_plan: bool,
    empty_floats: bool,
) -> (Rc<Watched>, Option<BreaksAt>) {
    let (watched, breaks_w) = recorder_of(
        copy,
        measured_kids,
        opts,
        col_vert,
        col_rl,
        line_col_w,
        own_plan,
        empty_floats,
    );
    (watched.with_positioned(positioned_in(copy)), breaks_w)
}

/// Абсолютные коробки, чей содержащий блок — сам ребёнок или его потомок:
/// их продолжения — поток этого ребёнка (css-position-3 §abspos-breaking;
/// css-multicol-1 §8.2: содержимое создаёт колонки переполнения).
fn positioned_in(copy: &Element) -> Vec<u64> {
    fn walk(e: &Element, contained: bool, out: &mut Vec<u64>) {
        for n in e.children.iter() {
            let crate::dom::Node::Element(k) = n else {
                continue;
            };
            let style = k.style.used();
            if contained
                && matches!(
                    style.reset_positioned.position,
                    Some(crate::style::computed::Position::Absolute)
                )
            {
                out.push(k.node_id);
            }
            let contains =
                contained || crate::style::computed::box_predicates::establishes_cb(&style);
            gpui::descend(|| walk(k, contains, out));
        }
    }
    let mut out = Vec::new();
    walk(
        copy,
        crate::style::computed::box_predicates::establishes_cb(&copy.style.used()),
        &mut out,
    );
    out
}

#[allow(clippy::too_many_arguments)]
fn recorder_of(
    copy: &Element,
    measured_kids: &RefCell<Vec<(u64, f32)>>,
    opts: &RenderOpts,
    col_vert: bool,
    col_rl: bool,
    line_col_w: Option<f32>,
    own_plan: bool,
    empty_floats: bool,
) -> (Rc<Watched>, Option<BreaksAt>) {
    let logical = if col_vert {
        if own_plan || !crate::layout::fragment::flow::vertical_copy(copy, col_rl) {
            return (Watched::new(&[]), None);
        }
        crate::layout::fragment::flow::logical_copy(copy, col_rl)
    } else {
        None
    };
    let copy = logical.as_ref().unwrap_or(copy);
    let measured = measured_kids
        .borrow()
        .iter()
        .any(|&(id, _)| id == copy.node_id);
    // A plain block tree is measured also when its column width is known only
    // after the stack box is laid out (`BreaksAt::Column`); a table or grid
    // tree only at a width known before (`kid_w`), its rows recorded by the
    // layout.
    let plain = !own_plan && plain_tree(copy);
    let rows = !own_plan
        && line_col_w.is_some()
        && (table_tree(copy) || grid_tree(copy) || flex_tree(copy));
    if !(measured || plain || rows) {
        return (Watched::new(&[]), None);
    }
    let blocks = BlockBox::collect(copy, ShapeCx::COLUMNS, opts.cx.frame());
    let breaks_w = (!measured).then(|| line_col_w.map_or(BreaksAt::Column, BreaksAt::Width));
    // Независимая измеренная копия сохраняет и корневую коробку: она нужна
    // для пересборки дополнительных видов после реальной меры рядов.
    let independent = measured
        && (col_vert
            || crate::layout::fragment::flow::independent_copy(copy)
            // Допуск получен до normalize: синтетическая нулевая высота
            // не является авторским ограничением с отдельным overflow.
            || empty_floats);
    // A measured box without block children keeps its measured lines alone
    // (css-break-3 §4.3 class B, orphans/widows by `Paragraph`); a box whose
    // estimate is replaced keeps its own border and padding edges too.
    // A box of another context without recorded parts keeps its own
    // estimate; its line boxes are not lines of the stack flow
    // (`flow::flow_lines`).
    let axis = if !col_vert {
        StackAxis::Horizontal
    } else if col_rl {
        StackAxis::VerticalRl
    } else {
        StackAxis::VerticalLr
    };
    match recorded(
        blocks.is_empty() && !independent,
        measured,
        crate::layout::fragment::flow::flow_lines(copy),
    ) {
        Recorded::Estimate => (Watched::new(&[]), None),
        Recorded::Lines => (Watched::for_lines(), breaks_w),
        Recorded::Blocks => (Watched::for_blocks_axis(blocks, axis, true), breaks_w),
        Recorded::BlocksOnly => (Watched::for_blocks_axis(blocks, axis, false), breaks_w),
    }
}

/// Что записывает рекордер копии, чьи точки разрыва даёт раскладка.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Recorded {
    /// Ничего: точки остаются у оценки.
    Estimate,
    /// Только измеренные строки.
    Lines,
    /// Блочную стопку (блоки, ряды таблиц, элементы сеток) и строки.
    Blocks,
    /// Блочную стопку корня другого контекста (сетка, таблица) без строк:
    /// его строки — не строки потока стопки (`flow::flow_lines`).
    BlocksOnly,
}

/// `empty` — у стопки нет ни блочных детей, ни таблицы, ни элементов сетки
/// (`BlockBox::is_empty`): корень-таблица и корень-сетка блочных детей не
/// имеют, но их ряды пишет стопка.
fn recorded(empty: bool, measured: bool, flow_lines: bool) -> Recorded {
    match (empty, measured, flow_lines) {
        (true, _, false) => Recorded::Estimate,
        (true, true, true) => Recorded::Lines,
        (false, _, false) => Recorded::BlocksOnly,
        _ => Recorded::Blocks,
    }
}

/// Строки копии срезаются `text-box-trim` у разрывов колонок (css-inline-3
/// §4.2; csswg-drafts#5335): срез многоколоночника или коробки копии.
/// Измеренные строки абзаца несут свои края без среза у разрыва: точки такой
/// копии сдвигает срез (`StackChild::line_trim`).
pub(super) fn trims_at_breaks(copy: &Element, merged: &crate::style::computed::Computed) -> bool {
    fn trims(e: &Element, depth: u8) -> bool {
        e.style.used().reset_text_box.text_box_trim_start
            || e.style.used().reset_text_box.text_box_trim_end
            || e.marks.host_trim_start
            || e.marks.host_trim_end
            || (depth > 0
                && e.children.iter().any(|n| match n {
                    crate::dom::Node::Element(k) => gpui::descend(|| trims(k, depth - 1)),
                    _ => false,
                }))
    }
    merged.reset_text_box.text_box_trim_start
        || merged.reset_text_box.text_box_trim_end
        || trims(copy, 5)
}

/// Таблица-корень копии, чьи ряды даёт раскладка (`breaks_w` или мера
/// раскладкой): может ли по стилю повторяться её шапка и подвал
/// (`break-inside: avoid*` секции, css-tables-3 §repeated-headers).
pub(super) fn repeatable(
    watched: &Watched,
    copy: &Element,
    breaks_w: Option<BreaksAt>,
    measured_kids: &RefCell<Vec<(u64, f32)>>,
) -> Option<(bool, bool)> {
    let laid_out = breaks_w.is_some()
        || measured_kids
            .borrow()
            .iter()
            .any(|&(id, _)| id == copy.node_id);
    let t = watched.blocks().filter(|_| laid_out)?.table.as_ref()?;
    Some((t.head.is_some_and(|s| s.2), t.foot.is_some_and(|s| s.2)))
}

#[cfg(test)]
mod tests {
    use super::{Recorded, recorded};

    #[test]
    fn measured_grid_or_table_root_keeps_its_block_recorder() {
        // A measured grid or table root has no block kids but rows to record;
        // the lines inside it are not lines of the stack flow.
        assert_eq!(recorded(false, true, false), Recorded::BlocksOnly);
        assert_eq!(recorded(false, false, false), Recorded::BlocksOnly);
        assert_eq!(recorded(false, true, true), Recorded::Blocks);
    }

    #[test]
    fn empty_stack_keeps_lines_or_the_estimate() {
        assert_eq!(recorded(true, true, true), Recorded::Lines);
        assert_eq!(recorded(true, false, true), Recorded::Blocks);
        assert_eq!(recorded(true, true, false), Recorded::Estimate);
    }
}
