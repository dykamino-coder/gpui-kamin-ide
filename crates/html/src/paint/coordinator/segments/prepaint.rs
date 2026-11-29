//! Source and node admission retained across heap-backed descendant visits.

use super::*;
use gpui::{AnyElement, PrepaintContext, PrepaintStack};

pub(crate) async fn prepaint_element(
    stack: &mut PrepaintStack,
    extent: Bounds<Pixels>,
    segments: Rc<[PaintSegment]>,
    slices: SourceSlices,
    child: &mut AnyElement,
    context: PrepaintContext<'_>,
) -> Result<(), PaintRecordError> {
    let source = Source::new(slices, false);
    let (pass, scopes) = context.with(|window, _| {
        let pass = window.paint_pass_id();
        let segments = window.enter_prepaint_segments(extent, segments)?;
        match window.paint_segment_clips() {
            Ok(clips) => source.remember((0, 0), clips),
            Err(error) => source.fail(error),
        }
        let source_scope = window.enter_render_context(Some(source.clone()));
        let slices = window.enter_paint_segment_slices(Rc::from([]))?;
        let traversal = window.enter_render_context(Some(Rc::new(gpui::PrepaintTraversal {
            enter_children: Rc::new(remember_clips),
        })));
        Ok::<_, PaintRecordError>((pass, (traversal, slices, source_scope, segments)))
    })?;
    let offset = context.absolute_offset(point(px(0.), px(0.)));
    child.prepaint_async(stack, context.clone()).await;
    drop(offset);
    drop(scopes);
    if !pass.is_live() || context.with(|window, _| window.paint_pass_id()) != pass {
        return Err(PaintRecordError::InvalidGeometry);
    }
    source.failure.take().map_or(Ok(()), Err)
}

pub(crate) async fn prepaint_node(
    stack: &mut PrepaintStack,
    id: u64,
    cb: Option<u64>,
    placed: gpui::Point<Pixels>,
    child: &mut AnyElement,
    context: PrepaintContext<'_>,
) {
    let source = context.with(|window, _| window.render_context::<Source>());
    let Some(source) = source else {
        child.prepaint_async(stack, context).await;
        return;
    };
    if source.slices.elsewhere.contains(&id) {
        return;
    }
    let scopes = context.with(|window, _| {
        let shift = source
            .slices
            .origins
            .get(&id)
            .map(|origin| placed - *origin)
            .filter(|by| *by != gpui::Point::default())
            .map(|by| window.enter_render_context(Some(Rc::new(shift::Shift(by)))));
        let key = capture_key(window);
        let slices = source.own(id, key).unwrap_or_else(|| {
            if key != 0 {
                Rc::from([])
            } else {
                shift::slices(
                    source
                        .slices
                        .nodes
                        .get(&id)
                        .cloned()
                        .unwrap_or_else(|| Rc::from([])),
                    shift::current(window),
                )
            }
        });
        let slices = window.enter_paint_segment_slices(slices)?;
        let clips = match cb.map(|cb| source.cb_clips(key, cb)) {
            Some(Some(clips)) => Some(window.enter_paint_segment_clips(&clips)?),
            Some(None) if key == 0 => return Err(PaintRecordError::InvalidGeometry),
            _ => None,
        };
        let node = window.enter_render_context(Some(Rc::new(CurrentNode(id))));
        Ok((node, clips, slices, shift))
    });
    match scopes {
        Ok(_scopes) => {
            child.prepaint_async(stack, context).await;
        }
        Err(error) => source.fail(error),
    }
}
