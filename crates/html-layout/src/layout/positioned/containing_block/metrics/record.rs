//! Адаптер LayoutId → исходная геометрия CB/OOF; prepaint и visual offset не читаются.

use super::{Dependencies, PositionedMetrics, Snapshot};
use crate::hooks::{IntoHooked, Wrap};
use crate::layout::fragment::geometry::Node;
use crate::layout::options::RenderOpts;
use crate::layout::positioned::containing_block::SpotCell;
use crate::style::computed::{BoxStyle, Computed};
use crate::style::values::value::px_lossy_zero;
use crate::values::ValueCx;
use gpui::{AnyElement, App, Bounds, LayoutId, Pixels, Window, point, px, size};
use std::{cell::RefCell, collections::HashMap, rc::Rc};
mod static_position;
use static_position::StaticPosition;
mod element;
mod settle;
pub(crate) use settle::{Settling, settled_offset};
mod margin;
use margin::margin_offset;

#[derive(Default)]
#[test_pub(fields)]
pub struct Recorder {
    #[test_pub]
    nodes: RefCell<HashMap<u64, Entry>>,
    spots: RefCell<HashMap<u64, StaticPosition>>,
    pub(super) flows: super::fragmentation::Recording,
    /// Anchored offsets found by the settling pass (`record::settle`).
    pub(super) offsets: RefCell<HashMap<u64, gpui::Point<Pixels>>>,
    /// Where the settling pass prepainted each box's own record.
    pub(super) records: RefCell<HashMap<u64, gpui::Point<Pixels>>>,
    /// Anchored boxes the settling pass could not anchor (`record::settle`).
    pub(crate) unsettled: RefCell<std::collections::HashSet<u64>>,
    /// The host laid out in its own box (`layout::collect_nodes`): its direct
    /// positioned children resolve against that box (CSS 2.1 §10.1).
    pub host: u64,
}

#[test_pub]
struct Entry {
    #[test_pub]
    node: Node,
    #[test_pub]
    cb: u64,
    #[test_pub]
    border: [f32; 4],
    #[test_pub]
    clone_edges: Option<(crate::layout::fragment::types::StackAxis, f32, f32)>,
    #[test_pub]
    positioned: bool,
}

impl Entry {
    fn padding(&self, bounds: Bounds<Pixels>) -> Bounds<Pixels> {
        let [t, r, b, l] = self.border;
        Bounds {
            origin: bounds.origin + point(px(l), px(t)),
            size: size(
                (bounds.size.width - px(l + r)).max(px(0.)),
                (bounds.size.height - px(t + b)).max(px(0.)),
            ),
        }
    }
}

impl Recorder {
    pub(super) fn normal(&self, id: u64, window: &Window) -> Option<Bounds<Pixels>> {
        self.nodes.borrow().get(&id)?.node.bounds(window)
    }

    pub fn spot(
        &self,
        id: u64,
        spot: &SpotCell,
        line: Option<super::super::LineBoxSlot>,
        style: &Computed,
        vcx: ValueCx<'_>,
    ) {
        let now = spot.get();
        let rtl = now.rtl && !now.vertical && !now.rotated;
        self.spots.borrow_mut().insert(
            id,
            StaticPosition::Probe(spot.clone(), line, margin_offset(style, rtl, vcx)),
        );
    }

    pub fn inline_spot(
        &self,
        id: u64,
        line: super::super::LineBoxSlot,
        rtl: bool,
        style: &Computed,
        vcx: ValueCx<'_>,
    ) {
        let margin = margin_offset(style, rtl, vcx);
        self.spots
            .borrow_mut()
            .insert(id, StaticPosition::Inline { line, rtl, margin });
    }

    #[test_pub]
    pub(crate) fn snapshot(&self, window: &Window) -> Snapshot {
        let nodes = self.nodes.borrow();
        let spots = self.spots.borrow();
        let mut snapshot = Snapshot::default();
        snapshot.families.clone_from(&self.flows.families);
        snapshot.cloned_boxes = nodes
            .iter()
            .filter_map(|(&id, entry)| Some((id, entry.clone_edges?)))
            .collect();
        snapshot.normal = nodes
            .iter()
            .filter_map(|(&id, entry)| Some((id, entry.node.bounds(window)?)))
            .collect();
        let settled = self.settled(&nodes, window);
        let records = self.records.borrow();
        snapshot.settled = settled
            .keys()
            .filter_map(|id| Some((*id, *records.get(id)?)))
            .collect();
        for (id, bounds) in snapshot.normal.iter_mut() {
            if let Some(d) = settled.get(&self.flows.families.get(id).copied().unwrap_or(*id)) {
                bounds.origin += *d;
            }
        }
        snapshot.relative = nodes
            .iter()
            .filter_map(|(&id, entry)| Some((id, entry.node.read(window)?.relative_offset)))
            .filter(|(_, offset)| *offset != gpui::Point::default())
            .collect();
        for (&id, entry) in nodes.iter().filter(|(_, e)| e.positioned) {
            let Some(cb) = nodes.get(&entry.cb) else {
                continue;
            };
            let (Some(layout), Some(cb_layout)) = (entry.node.read(window), cb.node.read(window))
            else {
                continue;
            };
            // Свободная ось без измеренного места остаётся незавершённой зависимостью.
            // Числовая оценка из соседей здесь недопустима.
            let (normal, static_rect, static_space) = match spots.get(&id) {
                Some(position) => {
                    let Some(resolved) = position.resolve(layout.normal, window) else {
                        continue;
                    };
                    resolved
                }
                None => (layout.normal, None, None),
            };
            let mut normal = normal;
            if let Some(d) = settled.get(&id) {
                normal.origin += *d;
            }
            let original_cb_rect = cb.padding(cb_layout.normal);
            snapshot
                .containing_blocks
                .insert(entry.cb, (cb.node, cb_layout.space));
            snapshot.positioned.insert(
                id,
                PositionedMetrics {
                    cb_id: entry.cb,
                    cb_fragment_id: cb.node,
                    original_cb_rect,
                    static_rect,
                    resolved_constraints: layout.space,
                    normal_offset: normal.origin - original_cb_rect.origin,
                    normal_size: normal.size,
                    dependencies: Dependencies {
                        containing_block: cb_layout.space,
                        positioned: layout.space,
                        static_position: static_space,
                    },
                },
            );
        }
        snapshot
    }
}

/// Декоратор исходного CSS-бокса сохраняет его LayoutId, не добавляя коробок solver.
pub fn wrap(id: u64, style: &BoxStyle, child: AnyElement, opts: &RenderOpts) -> AnyElement {
    match capture(id, style, opts) {
        Some(geometry) => geometry.wrap(child),
        None => child,
    }
}

/// Только метаданные записи переживают рекурсивную сборку детей, не весь BoxStyle.
pub fn capture(id: u64, style: &BoxStyle, opts: &RenderOpts) -> Option<Box<Recording>> {
    let recorder = opts.cx.position.geometry_record.as_ref()?;
    recorder.flows.policy(id, style);
    let b = style.borders();
    Some(Box::new(Recording {
        id,
        cb: if style.reset_positioned.position == Some(crate::style::computed::Position::Fixed) {
            style.fixed_cb_node
        } else {
            style.cb_node
        },
        positioned: crate::layout::box_kind::out_of_flow(style),
        border: [b.top, b.right, b.bottom, b.left].map(px_lossy_zero),
        clone_edges: style.reset_fragmentation.bdb_clone.then(|| {
            let axis = crate::layout::fragment::types::StackAxis::of(style.wm());
            let (head, tail) = if axis.is_vertical() {
                if axis == crate::layout::fragment::types::StackAxis::VerticalRl {
                    (
                        (style.reset_box_layout.padding.right, b.right),
                        (style.reset_box_layout.padding.left, b.left),
                    )
                } else {
                    (
                        (style.reset_box_layout.padding.left, b.left),
                        (style.reset_box_layout.padding.right, b.right),
                    )
                }
            } else {
                (
                    (style.reset_box_layout.padding.top, b.top),
                    (style.reset_box_layout.padding.bottom, b.bottom),
                )
            };
            (
                axis,
                px_lossy_zero(head.0) + px_lossy_zero(head.1),
                px_lossy_zero(tail.0) + px_lossy_zero(tail.1),
            )
        }),
        recorder: recorder.clone(),
    }))
}

pub struct Recording {
    id: u64,
    cb: u64,
    positioned: bool,
    border: [f32; 4],
    clone_edges: Option<(crate::layout::fragment::types::StackAxis, f32, f32)>,
    recorder: Rc<Recorder>,
}

#[cfg(test)]
mod static_tests;
