//! Хвост раскладки таблицы: сетка ячеек, дорожки, рамка и подписи (table_finish).

use crate::layout::build_contracts::Layer;
use crate::layout::options::RenderOpts;
use crate::layout::positioned::predicates::edge_set;
use crate::style::computed::BoxStyle;
use gpui::{AnyElement, Styled};
mod outer;
pub(crate) use outer::StartWrapper;
use outer::{finish_table_outer, table_outer_box};
mod tracks;
use tracks::table_tracks;
mod floors;
use floors::{table_grid_child, table_size_floors};
mod grid_box;
use grid_box::{paint_table_border, table_grid_box};
mod captions;
use captions::{collect_captions, wrap_with_captions};

use super::context::{RowsOut, TableGeom, TableLayers};

pub(super) async fn table_finish(
    stk: &mut reblessive::Stk,
    geom: &TableGeom<'_>,
    layers: &TableLayers<'_>,
    out: &mut RowsOut,
    opts: &RenderOpts,
) -> AnyElement {
    let px_of = |l| geom.px_of(l, opts);
    let mut grid_children = std::mem::take(&mut out.under);
    if layers.paint_layers {
        grid_children.push(
            opts.cx
                .contracts
                .build
                .layer(Layer::CellBackgrounds(out.cell_bgs.clone())),
        );
    }
    grid_children.append(&mut out.cells);
    if layers.paint_layers {
        grid_children.push(
            opts.cx
                .contracts
                .build
                .layer(Layer::collapsed_edges(out.table_edges.clone(), &opts.cx)),
        );
    }
    grid_children.append(&mut out.cells_over);
    let cells = grid_children;
    // Части таблицы, чью раскладку читает фрагментация (`watch::table_part`).
    let key = crate::layout::table::grid_rows::table_key(geom.e);
    let mark = |part, el| crate::layout::fragment::paginate::watch::table_part(key, part, el, opts);
    // Заголовок таблицы живёт ВНЕ коробки таблицы (CSS 2.1 §17.4:
    // анонимная обёртка держит заголовок и коробку) — рамка и обрезка
    // таблицы его не трогают; `caption-side: bottom` ставит его под сетку.
    let mut caps_top: Vec<AnyElement> = Vec::new();
    let mut caps_bot: Vec<AnyElement> = Vec::new();
    collect_captions(
        stk,
        geom.e,
        geom.inherited,
        opts,
        &mut caps_top,
        &mut caps_bot,
    )
    .await;

    // Оси таблицы ЛОГИЧЕСКИЕ, как и у сетки: колонки идут вдоль строки. При
    // вертикальном письме строка идёт сверху вниз, и дорожки колонок
    // становятся физическими рядами. Своей ветки у таблицы не было, и её
    // сетка строилась физической — мимо уже переставленных осей.
    // Ширины колонок фиксированной раскладки — из ПЕРВОГО ряда
    // (CSS 2.1 §17.5.2.1): ячейка с шириной держит её, остальные делят
    // остаток поровну.
    let (first_row_widths, tracks, table_tall) = table_tracks(geom, opts);
    // Не строить дорожки рядов без `table_tall`: ряд без заданной высоты
    // обязан остаться авто-дорожкой там, где стол не растянут
    // (`margin-applies-to-001…007`, `margin-bottom-applies-to-001…007`,
    // `table-cell-overflow-explicit-height-001/002`,
    // `percentage-sizing-of-table-cell-children-004`,
    // `subpixel-table-cell-height-001`).
    let grid_box = table_grid_box(
        geom.e,
        geom.inherited,
        &geom.row_elements,
        &geom.grid,
        tracks,
        table_tall,
    );
    // Сросшиеся рамки: у таблицы нет паддинга, а кромка между её рамкой и
    // краевыми ячейками одна — ячейки накрывают ВНУТРЕННЮЮ ПОЛОВИНУ рамки
    // (CSS 2.1 §17.6.2). Рамка при этом рисуется ПОВЕРХ фонов ячеек, как и
    // все сросшиеся кромки: обычная рамка коробки красится под детьми и
    // закрашивалась бы их фоном. Поэтому у самой коробки рамка снимается,
    // её место держит паддинг, сетка выезжает на его половину, а красит
    // рамку кольцевой квад ПОСЛЕ сетки.
    let border_collapse = geom.e.style.cascaded().inh.table_list.border_collapse;
    let collapse = border_collapse == Some(true)
        || (border_collapse.is_none() && geom.e.attr("rules").is_some());
    // Минимумы таблицы меряются ПОЛНОЙ коробкой с рамкой и паддингом
    // (css-tables-3 §computing-the-table-height, CSSWG #5336): пороги
    // пересчитываются в контентные, компенсацию вернёт общий слой.
    let (pad_px, min_h, min_w, table_border_box, fixed_floor) = table_size_floors(
        geom.e,
        geom.spacing,
        geom.cols,
        geom.bw,
        px_of,
        first_row_widths,
        collapse,
    );
    // §17.4: `position` и края — свойства ОБЁРТКИ таблицы, а не её сетки;
    // ширину сетки решает §17.5.2.2 (сжатие по содержимому). Пока коробка
    // одна, абсолютная таблица с ОБОИМИ краями инлайн-оси получала ширину от
    // краёв, и колонки расползались: сжатие у нас выражено только
    // `align_self`, а его у абсолютной коробки с двумя краями не спрашивают.
    let split_wrapper = matches!(
        geom.inherited.reset_positioned.position,
        Some(crate::style::computed::Position::Absolute)
            | Some(crate::style::computed::Position::Fixed)
    ) && edge_set(geom.inherited.reset_positioned.inset.left)
        && edge_set(geom.inherited.reset_positioned.inset.right)
        && geom.e.style.used().reset_box_layout.width.is_none();
    // Стиль СЕТКИ — без позиционирования и краёв: их заберёт обёртка.
    let grid_style = split_wrapper.then(|| {
        let mut c = geom.inherited.clone();
        c.reset_positioned.position = None;
        c.reset_positioned.inset = Default::default();
        c.reset_positioned.z_index = None;
        c
    });
    let inherited: &BoxStyle = grid_style.as_ref().unwrap_or(geom.inherited);
    let needs_clone = collapse
        || table_border_box
        || min_h != geom.e.style.used().reset_box_layout.min_height
        || min_w != geom.e.style.used().reset_box_layout.min_width
        || fixed_floor.is_some();
    let mut outer = table_outer_box(
        geom.e,
        geom.bw,
        geom.outer_win,
        collapse,
        pad_px,
        min_h,
        min_w,
        table_border_box,
        fixed_floor,
        inherited,
        needs_clone,
        &opts.cx,
    );
    // Таблица без заданной ширины СЖИМАЕТСЯ по содержимому, а не растягивается
    // на родителя (CSS 2.1 §17.5.2, shrink-to-fit). Пока она растягивалась,
    // две короткие колонки разъезжались к противоположным краям — видно на
    // `shaping-tatweel-002`, где одинаковые знаки стояли по краям окна.
    //
    // A used `align-self` cancels the shrink: for a GRID item this axis is
    // the block axis (css-align-3 §6.2, `taffy: grid/alignment.rs:145`), the
    // inline shrink is led by `justify-self`, and a start alignment here only
    // took the track height away from the table.
    // The used value is read: a grid item table keeps its stretch
    // (`render::blocks::ordered_children`), and the author's `align-self` of
    // a table in block flow does not apply (box stage, css-align-3 §6.1).
    if geom.e.style.used().reset_box_layout.width.is_none()
        && inherited.reset_flex.align_self.is_none()
    {
        outer.style().align_self = Some(gpui::AlignItems::FlexStart);
    }
    // Пол GRIDMIN (css-tables-3 §3.9): гибкая раскладка не ужимает стол по
    // главной оси ниже min-content его решётки — `vendor/taffy` `flexbox.rs`,
    // признак `item_is_table` (`table-as-item-auto-min-width`, `-wide-content`).
    outer.style().item_is_table = Some(true);
    // Table baselines come from rows, never the empty grid/caption shim.
    outer.style().baseline_unavailable = Some(!geom.have_rows);
    // An enclosing `inline-block` takes no baseline from a table at any block
    // depth (CSS 2.1 §10.8.1 counts line boxes only; Blink
    // `block_layout_algorithm.cc` `PropagateBaselineFromBlockChild`: "table's
    // don't contribute any baselines"). The wrappers below carry the same mark.
    outer.style().no_inline_block_baseline = Some(true);
    // КОРНЕВОЙ стол (`<html display: table>`): родитель — блок стенда, где
    // `align-self` не работает, и стол растягивался на всё окно. Гибкая
    // обёртка возвращает сжатие по содержимому и центрирование `margin: auto`.
    let root_table = matches!(geom.e.tag.as_str(), "html" | "body")
        && geom.e.style.used().reset_box_layout.width.is_none();
    // `border-spacing` задан по ЛОГИЧЕСКИМ осям таблицы: первое значение —
    // зазор между КОЛОНКАМИ (инлайн-ось), второе — между РЯДАМИ (блочная
    // ось). css-writing-modes-3 §7.2 «Dimension Mapping» переносит их на
    // физические оси письмом ТАБЛИЦЫ: в вертикальном письме инлайн-ось
    // вертикальна, поэтому первое значение становится физическим
    // ВЕРТИКАЛЬНЫМ зазором, второе — горизонтальным. Решётка выше уже
    // транспонирована (`grid_box`: дорожки колонок легли в
    // `grid_template_rows`, ряды пошли колонками), а зазоры оставались
    // физическими — стол выходил перекошенным зеркально
    // (`border-spacing-vrl-002`: 160.0×70.0 вместо 100×100). Гейт — тот же
    // `e.style.vertical`, что и у решётки: иначе они разъедутся.
    // Стол БЕЗ рядов не несёт блочных зазоров, без рядов и колонок — и
    // строчных: пустой `<table>` у Blink/Gecko — только рамки. У нас
    // оставалась коробка 4×4 (умолчание 2px), и в
    // `caption-relative-positioning` между двумя подписями светила красная
    // полоса. Столы с рядами не меняются.
    let mut outer = table_grid_child(
        &out.table_edges,
        geom.e,
        geom.spacing,
        &geom.from_cols,
        geom.bw,
        geom.have_rows,
        cells,
        grid_box,
        collapse,
        outer,
        &mark,
    );
    outer = paint_table_border(
        out.table_edges.clone(),
        geom.e,
        geom.bw,
        geom.outer_win,
        collapse,
        inherited,
        outer,
    );
    // Out-of-flow children are boxes of the table box itself, not of its grid
    // (`anon::table_out_of_flow`): laid out against its padding box and
    // painted after its in-flow content.
    let out_of_flow = crate::layout::table::anon::table_out_of_flow(&geom.e.children);
    if !out_of_flow.is_empty() {
        let boxes = opts
            .cx
            .contracts
            .build
            .blocks_stack(stk, &out_of_flow, geom.inherited, opts)
            .await;
        outer = gpui::ParentElement::children(outer, boxes);
    }
    let shrink_wrap = root_table
        || (geom.e.style.used().reset_box_layout.width.is_none()
            // Заданная высота или её порог приходят от РАСКЛАДКИ родителя:
            // обёртка рвёт эту связь (без отсечки ломается
            // `min-height-table-2`).
            && geom.e.style.used().reset_box_layout.height.is_none()
            && geom.e.style.used().reset_box_layout.min_height.is_none()
            && !inherited.stretched
            && geom.e.style.used().reset_flex.flex_basis.is_none()
            && inherited.reset_flex.align_self.is_none()
            && geom.e.style.used().reset_grid.grid_col.is_none()
            && geom.e.style.used().reset_grid.grid_row.is_none());
    finish_table_outer(
        geom.e,
        caps_top,
        caps_bot,
        split_wrapper,
        inherited,
        root_table,
        outer,
        shrink_wrap,
        &mark,
        &opts.cx,
    )
}
