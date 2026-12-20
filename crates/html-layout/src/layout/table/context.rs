//! Контракты табличного конвейера: геометрия для чтения, слои, курсор и выход.

use super::probes::{CellBgs, CellEdges, RowRects};
use crate::dom::Element;
use crate::layout::build_contracts::RefBox;
use crate::style::computed::BoxStyle;
use crate::style::values::value::Color;
use gpui::AnyElement;
use std::collections::HashMap;

pub(super) struct TableGeom<'a> {
    pub e: &'a Element,
    pub inherited: &'a BoxStyle,
    pub cols: u16,
    pub(crate) zero_cols: Vec<bool>,
    pub grid: super::slot_grid::TableGrid<'a>,
    pub(crate) cols_collapsed: Vec<bool>,
    pub(crate) collapse_cells: bool,
    pub(crate) win_edges: HashMap<u64, [f32; 4]>,
    /// Used styles of collapsed-model cells, shared by like cells of this build.
    pub(crate) edge_styles: super::cell_borders::EdgeStyles,
    pub(crate) table_is_vertical: bool,
    pub(crate) table_font: f32,
    pub(crate) table_em: f32,
    pub(crate) table_family: String,
    pub(crate) row_elements: Vec<&'a Element>,
    pub(crate) spacing: (f32, f32),
    pub(crate) from_cols: Vec<Option<f32>>,
    pub(crate) col_widths: Vec<(Option<f32>, Option<f32>)>,
    pub(crate) cols_pct: Vec<Option<f32>>,
    pub bw: [f32; 4],
    pub(crate) outer_win: [f32; 4],
    pub(crate) have_rows: bool,
}

#[test_pub]
pub(super) struct ColumnLayer<'a> {
    pub element: Option<&'a Element>,
    pub rects: Option<RowRects>,
}

#[derive(Clone, Copy)]
#[test_pub]
pub(super) struct GroupEdge<'a> {
    pub element: &'a Element,
    pub first: bool,
    pub last: bool,
}

#[test_pub]
pub(super) struct TableLayers<'a> {
    pub columns: Vec<ColumnLayer<'a>>,
    pub groups: Vec<ColumnLayer<'a>>,
    pub(crate) group_of: HashMap<u64, GroupEdge<'a>>,
    pub(crate) paint_layers: bool,
    pub(crate) rules_groups: bool,
}

pub(super) struct RowCursor {
    pub(crate) row_ix: usize,
    pub(crate) col_ix: usize,
    /// Порядок ячеек в сетке, независимо от стабильного ключа DOM.
    pub(crate) cell_order: u32,
    pub(crate) group_refs: HashMap<u64, RefBox>,
    pub(crate) group_bands: HashMap<u64, RowRects>,
}

#[derive(Default)]
pub(super) struct RowsOut {
    pub under: Vec<AnyElement>,
    pub cells: Vec<AnyElement>,
    pub(crate) cells_over: Vec<AnyElement>,
    pub(crate) cell_bgs: CellBgs,
    pub(crate) table_edges: CellEdges,
}

pub(super) struct RowState<'a> {
    pub row: &'a Element,
    pub(crate) carry: super::anon::RowCarry<'a>,
    pub(crate) row_ref: RefBox,
    pub(crate) row_rects: Option<RowRects>,
    pub(crate) grp_band: Option<RowRects>,
    pub inherited: &'a BoxStyle,
    pub(crate) row_style: BoxStyle,
}

pub(super) struct CellLayout {
    pub cell: Element,
    pub(crate) cm: BoxStyle,
    pub(crate) span_cols: u16,
    pub(crate) span_rows: u16,
    pub(crate) spans_collapsed: bool,
    pub clipped: bool,
    pub(crate) cell_edge: Option<CellEdge>,
}

pub(super) struct CellEdge {
    pub widths: [f32; 4],
    pub colors: [Color; 4],
    pub styles: [u8; 4],
    pub doc_ix: u32,
}

impl TableGeom<'_> {
    pub fn px_of(
        &self,
        l: Option<crate::style::values::value::Len>,
        opts: &crate::layout::options::RenderOpts,
    ) -> f32 {
        crate::text::metrics::spacing_px(l, &self.table_family, self.table_em, opts.cx.vcx())
    }
}
