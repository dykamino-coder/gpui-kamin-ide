//! Structural table boxes are placed by the same final tracks as their cells.

use super::super::context::{ColumnLayer, TableGeom, TableLayers};
use crate::dom::Element;
use crate::layout::{options::RenderOpts, retained::capture};
use gpui::{AnyElement, IntoElement, Styled, div};

pub(super) fn append(
    geom: &TableGeom<'_>,
    layers: &TableLayers<'_>,
    opts: &RenderOpts,
    output: &mut Vec<AnyElement>,
) {
    if !gpui::document_layout_naming() || opts.frag.layout_capture.is_none() {
        return;
    }
    let rows = geom.grid.rows.len();
    for (index, row) in geom.grid.rows.iter().enumerate() {
        part(geom, opts, output, row.element, (index, 1), (0, geom.cols));
        let Some(group) = row.group else { continue };
        if index > 0 && same(geom.grid.rows[index - 1].group, Some(group)) {
            continue;
        }
        let count = geom.grid.rows[index..]
            .iter()
            .take_while(|row| same(row.group, Some(group)))
            .count();
        if let Ok(count) = u16::try_from(count) {
            part(geom, opts, output, group, (index, count), (0, geom.cols));
        }
    }
    let Ok(rows) = u16::try_from(rows) else {
        return;
    };
    columns(geom, opts, output, &layers.columns, rows);
    columns(geom, opts, output, &layers.groups, rows);
}

fn same(a: Option<&Element>, b: Option<&Element>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => std::ptr::eq(a, b),
        _ => false,
    }
}

fn columns(
    geom: &TableGeom<'_>,
    opts: &RenderOpts,
    output: &mut Vec<AnyElement>,
    layers: &[ColumnLayer<'_>],
    rows: u16,
) {
    let mut index = 0;
    while index < layers.len() {
        let Some(element) = layers[index].element else {
            index += 1;
            continue;
        };
        let count = layers[index..]
            .iter()
            .take_while(|layer| same(layer.element, Some(element)))
            .count();
        if let Ok(count) = u16::try_from(count) {
            part(geom, opts, output, element, (0, rows), (index, count));
        }
        index += count;
    }
}

fn part(
    geom: &TableGeom<'_>,
    opts: &RenderOpts,
    output: &mut Vec<AnyElement>,
    element: &Element,
    row: (usize, u16),
    column: (usize, u16),
) {
    // Out-of-flow track items do not participate in track sizing. Their used
    // border boxes still come from grid layout, not a prepaint union of cells.
    let (_identity, owner, number) = capture::element_identity(opts, element);
    let item = super::super::rows::place_cell_in_grid(
        row.0 + 1,
        geom.e,
        geom.cols,
        &geom.row_elements,
        column.0,
        column.1,
        row.1,
        div().absolute().inset_0().row_span(1).col_span(1),
    );
    output.push(capture::wrap(
        item.into_any_element(),
        owner,
        number,
        opts.frag.layout_capture.clone(),
    ));
}
