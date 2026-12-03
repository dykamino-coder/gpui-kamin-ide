//! Allocations retained by detached band plans in a solved-layout recording.

use super::Slot;
use kamin_heap::{HeapSize, Ops};
use std::{any::Any, rc::Rc, sync::Arc};

pub(super) fn report(outputs: &Rc<dyn Any>, sink: &mut gpui::HeapSink) {
    let Some(snapshot) = outputs.downcast_ref::<super::cache::PublishedPlans>() else {
        return;
    };
    let plans = &snapshot.plans;
    let mut ops = Ops::with_sink(sink);
    ops.at("layout/solved/band-plans", |ops| {
        ops.buffer(plans.as_ptr(), plans.capacity());
        ops.buffer(
            snapshot.clamp.entries.as_ptr(),
            snapshot.clamp.entries.capacity(),
        );
        ops.table::<(u32, Vec<(f32, f32)>)>(snapshot.clamp.rows.capacity());
        for row in snapshot.clamp.rows.values() {
            ops.buffer(row.as_ptr(), row.capacity());
        }
        for plan in plans {
            if ops.shallow(Rc::as_ptr(plan)) != 0 {
                slots(&plan.plan.slots, ops);
                ops.buffer(plan.geometries.as_ptr(), plan.geometries.capacity());
                for geometry in &plan.geometries {
                    geometry.heap(ops);
                }
            }
        }
    });
}

fn slots(items: &Vec<Slot>, ops: &mut Ops) {
    ops.buffer(items.as_ptr(), items.capacity());
    for slot in items {
        slot.geometry.heap_size(ops);
        ops.buffer(slot.clamp.entries.as_ptr(), slot.clamp.entries.capacity());
        ops.table::<(u32, Vec<(f32, f32)>)>(slot.clamp.rows.capacity());
        for row in slot.clamp.rows.values() {
            ops.buffer(row.as_ptr(), row.capacity());
        }
        if let Some(shapes) = &slot.shapes
            && ops.shallow(Arc::as_ptr(shapes)) != 0
        {
            for shapes in [&shapes.0, &shapes.1] {
                ops.buffer(shapes.as_ptr(), shapes.capacity());
                for shape in shapes {
                    shape_heap(shape, ops);
                }
            }
        }
        slots(&slot.kids, ops);
    }
}

fn shape_heap(shape: &crate::layout::float::shapes::FloatShape, ops: &mut Ops) {
    use crate::layout::float::shapes::FloatShape;
    match shape {
        FloatShape::Poly { pts, .. } => {
            if ops.shallow(Arc::as_ptr(pts)) != 0 {
                ops.buffer(pts.as_ptr(), pts.capacity());
            }
        }
        FloatShape::Profile { ext, .. } => {
            if ops.shallow(Arc::as_ptr(ext)) != 0 {
                ops.buffer(ext.as_ptr(), ext.capacity());
            }
        }
        FloatShape::RoundedBox { shape, .. } => {
            ops.shallow(Arc::as_ptr(shape));
        }
        _ => {}
    }
}
