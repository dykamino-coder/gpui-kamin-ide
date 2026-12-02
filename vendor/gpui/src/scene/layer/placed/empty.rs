//! Preserve host places even when admission removed every command.

use super::*;

/// The run of a box none of whose commands landed in this placement, when
/// the placement's clip (with the clips that placed the run before) misses
/// the run's whole area: whatever the box paints there is cut away, as a box
/// painted directly whose commands the content mask culled
/// (`Scene::insert_primitive`) keeps its run without commands. Its empty run
/// stays in the dest before the next placed command, so the layer holds
/// the box: a paint-only edit of it records it again (nothing lands) or
/// waits while it is off the screen, instead of painting the layer anew.
/// A host with no landed commands is retained even inside the visible clip: its later
/// paint may introduce decoration. `None` for another missing command or if the
/// placement is not one shift and clip.
pub(super) fn run(
    run: &BoxRange,
    map: &PlacedMap,
    dest: &Scene,
    route: Option<Placed>,
) -> Option<BoxRange> {
    let at = map.at.or(route)?;
    let placed = run.placed.map_or(at, |p| p.then(at));
    let area = record::geometry::bounds(run.area, at.offset);
    let host = matches!(run.env.painter, crate::scene::RunPainter::Host(_));
    if !host
        && !placed
            .clip
            .is_some_and(|clip| area.intersect(&clip).is_empty())
    {
        return None;
    }
    // Keep an empty position before the next carried command.
    let end = map
        .ops
        .iter()
        .skip(run.ops.start as usize)
        .find(|m| m.op < MANY)
        .map_or(dest.paint_operations.len() as u32, |m| m.op);
    let (env, replaceable) = landed(run, dest, at.offset);
    Some(BoxRange {
        owner: run.owner,
        area,
        ink: None,
        ops: end..end,
        env,
        replaceable,
        placed: Some(placed),
        group: run.group,
    })
}
