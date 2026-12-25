//! Цикл рядов таблицы: ячейки, рамки ячеек, фоны (table_rows).

use crate::layout::options::RenderOpts;
use crate::layout::table::table_finish;
use gpui::AnyElement;
mod row_setup;
use row_setup::{RowBands, push_empty_row_track, row_band_probes};
mod cell;
mod cell_alignment;
mod cell_box;
mod cell_columns;
mod cell_div;
mod cell_heights;
mod cell_inside;
pub(super) use cell_inside::place_cell_in_grid;
mod cell_size;
mod edge_probes;
mod emit;
use cell::table_cell;

use super::context::{RowCursor, RowState, RowsOut, TableGeom, TableLayers};
use crate::style::cascade::materialize::box_style;

pub(super) async fn table_rows(
    stk: &mut reblessive::Stk,
    rows: &[super::anon::TableRow<'_>],
    geom: &TableGeom<'_>,
    layers: &TableLayers<'_>,
    cursor: &mut RowCursor,
    out: &mut RowsOut,
    opts: &RenderOpts,
) -> AnyElement {
    let vcx = opts.cx.vcx();
    // A positioned table is the containing block of the absolute boxes in
    // its cells, anonymous ones included: anonymous table boxes are never
    // positioned (CSS 2.1 §17.2.1, §10.1; Blink `LayoutTable::AddChild` keeps
    // them in the anonymous cell). The layer opens before the first cell and
    // takes only boxes whose nearest containing block is the table (a strict
    // layer: a positioned cell keeps its own), and `table_finish` makes them
    // children of the table box.
    let cb_layer = crate::text::inline::establishes_cb(geom.inherited).then(|| {
        crate::layout::positioned::layer_scope::LayerScope::strict(
            &opts.cx.position.state,
            geom.inherited,
            crate::style::computed::stacking::fixed_cb_layer_box(geom.inherited),
            opts.cx.scroll.node.clone(),
        )
    });
    // Буфер полосы группы рядов — общий для всех её рядов (`RowRects`).
    for record in rows {
        let row = record.element;
        let carry = record.carry;
        cursor.row_ix += 1;
        let row_ref: crate::layout::build_contracts::RefBox = Default::default();
        let RowBands {
            row_rects,
            grp_band,
        } = row_band_probes(
            &mut cursor.group_bands,
            &mut out.under,
            &layers.group_of,
            row,
            carry,
            &opts.cx,
        );
        // Письмо к строкам НЕ ПРИМЕНЯЕТСЯ (раскладку ряда ведёт таблица,
        // CSS Writing Modes §3.1) — но ВЫЧИСЛЕННОЕ значение наследуется в
        // ячейки как у любого свойства: `tr { writing-mode; line-height: 5ch }`
        // обязан дать ячейке вертикальное содержимое (ch-units-vrl-*).
        // Ряд у нас и так не строит своей коробки — урезать нечего.
        let own = row.style.clone();
        // Слой ГРУППЫ строк между таблицей и рядом: наследуемое с `<tbody>`
        // течёт вниз, как у любого предка.
        let group_layer;
        let inherited = match carry.group {
            Some(g) => {
                group_layer = box_style(geom.inherited, &g.style, vcx);
                &group_layer
            }
            None => geom.inherited,
        };
        // Направление на строке ОСТАЁТСЯ: его обнуление сдвигает ячейки в
        // `position-relative-table-*-left`.
        // Не доводить до ячеек наследуемые свойства САМОЙ таблицы
        // (`inherit(geom.inherited, &e.style)` как основа). Дыра настоящая —
        // `white-space` и шрифт с тега таблицы до ячейки не доходят, — но
        // `ws-break-spaces-applies-to` это не чинит (сохранённые пробелы в
        // ячейке теряются НЕ здесь), а css-text ломает
        // (`shaping-tatweel-002/003`, `shaping-join-003`).
        // `inherited` — УЖЕ слитый стиль самой таблицы, поэтому второй мерж
        // сырого `e.style` разрешал относительные единицы повторно:
        // `font-size: 2em` на теге давал ячейке 64 точки вместо 32, строки
        // не влезали в колонку и таблица разъезжалась на лишние полосы
        // (вся семья `table-anonymous-objects-059…098`).
        let row_style = crate::style::cascade::materialize::box_style(inherited, &own, vcx);
        push_empty_row_track(
            cursor.row_ix,
            geom.grid.rows[cursor.row_ix - 1].covered,
            geom.e,
            geom.cols,
            &mut out.cells,
            row,
        );
        cursor.col_ix = 0;
        let row_state = RowState {
            row,
            carry,
            row_ref,
            row_rects,
            grp_band,
            inherited,
            row_style,
        };
        for slot in &geom.grid.rows[cursor.row_ix - 1].cells {
            cursor.col_ix = slot.column;
            table_cell(stk, geom, layers, cursor, out, opts, &row_state, *slot).await;
            cursor.cell_order = cursor.cell_order.saturating_add(1);
        }
    }

    // Порядок слоёв сетки: полосы дорожек/рядов → фоны ячеек → сросшиеся
    // кромки → коробки ячеек с содержимым (см. `under`, `cell_bgs`). Прежде
    // слой кромок шёл ПОСЛЕДНИМ и накрывал всё содержимое ячеек.
    table_finish(stk, geom, layers, out, cb_layer, opts).await
}
