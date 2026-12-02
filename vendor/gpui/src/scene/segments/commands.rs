//! Проекция каждого допуска выполняется до композиции неизменяемого сегмента.

use super::*;

impl Scene {
    pub(super) fn segment_commands(
        &self, id: PaintSegmentId, ordinal: Option<u32>, scale: f32,
        groups: &[Vec<Group>], extent: Bounds<ScaledPixels>, excluded: Option<&Rc<Clip>>,
    ) -> (Scene, Option<PaintSegment>) {
        let mut output = Scene { in_group: self.in_group, ..Scene::default() };
        let Some(capture) = &self.segment_capture else { return (output, None); };
        // Where each command of a record with box runs lands in this segment.
        if self.book.record_runs.is_some() && self.groups.is_empty() {
            output.book.placed_map = Some(crate::scene::layer::PlacedMap::new(None, self.paint_operations.len()));
        }
        let admits = |route: &&PaintSegment| route.id == id && ordinal.is_none_or(|ordinal| route.ordinal == ordinal);
        let entry = capture.entry.scopes.iter().find(admits).copied();
        let mut first = None;
        let layer_route = entry.or_else(|| capture.primitives.iter()
            .find_map(|tag| tag.routes.iter().find(admits).copied()));
        let mut tags = capture.primitives.iter();
        let mut primitive_index = 0;
        // KaminIDE patch: a marked command lands under its node; where each lands (`marks`).
        let at_segment = |route: PaintSegment| ((route.destination - route.source).scale(scale), extent);
        let mut map = layer_route.and_then(|route| { let (offset, clip) = at_segment(route); self.segment_mapping(offset, clip) });
        let mut marks = self.scroll.marks.iter().peekable();
        // KaminIDE patch: where each source command landed, for the hit entries.
        let mut landed_at = Vec::with_capacity(self.paint_operations.len() + 1);
        let mut tag_at = Vec::with_capacity(self.paint_operations.len() + 1);
        for (source, operation) in self.paint_operations.iter().enumerate() {
            landed_at.push(output.paint_operations.len());
            tag_at.push(primitive_index);
            let mark = marks.next_if(|mark| mark.op as usize == source);
            let (before, mut landings) = (output.paint_operations.len(), 0);
            match operation {
                PaintOperation::Primitive(primitive) => {
                    let tag = tags.next().expect("captured primitive tag");
                    let unclipped = capture.unclipped_groups.contains(&primitive_index);
                    primitive_index += 1;
                    if let Primitive::Surface(surface) = primitive {
                        if surface.group > 0 {
                            let Some(copies) = groups.get(surface.group as usize - 1) else { continue; };
                            for group in copies.iter().filter(|group| ordinal.is_none_or(|ordinal| group.route.ordinal == ordinal)) {
                                let mut primitive = primitive.clone();
                                let Primitive::Surface(surface) = &mut primitive else { unreachable!() };
                                surface.group = group.index;
                                let route = if copies.len() > 1 { group.route } else {
                                    entry.or_else(|| tag.routes.iter().find(admits).copied()).unwrap_or(group.route)
                                };
                                // Вход группы уже размещён; выход не получает второй перенос.
                                surface.bounds = record::geometry::bounds(group.bounds, (route.source - route.destination).scale(scale));
                                if unclipped { surface.content_mask.bounds = surface.bounds; }
                                let clips = if group.atomic { tag.clips.as_ref() } else { group.clips.as_ref() };
                                let clip = Tag::clip_chain(clips, excluded, route, scale, extent);
                                let clip = if group.atomic { tag.admission(route, scale, clip) } else { clip };
                                record::geometry::primitive(&mut primitive, (route.destination - route.source).scale(scale), Some(clip));
                                // KaminIDE patch: the copy's entries land at its label, cut as it is.
                                let label = output.paint_operations.len();
                                output.insert_primitive(primitive);
                                let place = crate::scene::hits::Place { clip: Some(clip), ..Default::default() };
                                output.hits.append_list(&group.hits, label, place);
                                first.get_or_insert(route);
                            }
                            continue;
                        }
                    }
                    for route in tag.routes.iter().filter(admits).copied() {
                        let mut primitive = primitive.clone();
                        let clip = Tag::clip_chain(tag.clips.as_ref(), excluded, route, scale, extent);
                        let clip = tag.admission(route, scale, clip);
                        let offset = (route.destination - route.source).scale(scale);
                        let (at, quads) = (output.paint_operations.len(), output.quads.len());
                        match mark {
                            Some(mark) => output.insert_marked(primitive, mark, offset, clip, &self.book.images),
                            None => {
                                record::geometry::primitive(&mut primitive, offset, Some(clip));
                                output.insert_image_primitive(primitive, &self.book.images);
                            }
                        }
                        if output.paint_operations.len() > at {
                            landings += 1;
                            let quad = (output.quads.len() > quads).then_some(quads);
                            let placed = crate::scene::layer::Placed { offset, clip: Some(clip) };
                            crate::scene::layer::PlacedMap::set(&mut output.book.placed_map, source, at, quad, placed);
                        }
                        first.get_or_insert(route);
                    }
                }
                PaintOperation::StartLayer(bounds, _) => {
                    let route = layer_route.or(first);
                    let delta = route.map_or(Point::default(), |route| (route.destination - route.source).scale(scale));
                    output.push_layer(record::geometry::bounds(*bounds, delta).union(&extent));
                }
                // A dormant command lands at its segment's place, under its node again.
                PaintOperation::Dormant(primitive) if mark.is_some() && layer_route.or(first).is_some() => {
                    let (Some(mark), Some(route)) = (mark, layer_route.or(first)) else { unreachable!() };
                    let (offset, clip) = at_segment(route);
                    output.insert_marked(Primitive::clone(primitive), mark, offset, clip, &self.book.images);
                }
                _ => output.replay_operation(operation.clone()),
            }
            if let Some(map) = map.as_mut() {
                let landed = output.paint_operations.len() > before;
                map.push(landed.then_some(before), landings > 1);
            }
        }
        landed_at.push(output.paint_operations.len());
        tag_at.push(primitive_index);
        // KaminIDE patch: each entry the record painted lands with its box's
        // fragment in this segment, moved and cut as its box's commands are;
        // entries copied in from nested records go where the commands they
        // landed before go.
        if let Some(list) = self.hits.sealed() {
            let place = |tag: &Tag, route: PaintSegment| {
                let clip = Tag::clip_chain(tag.clips.as_ref(), excluded, route, scale, extent);
                let clip = tag.admission(route, scale, clip);
                let offset = (route.destination - route.source).scale(scale);
                crate::scene::hits::Place { offset, clip: Some(clip), ..Default::default() }
            };
            let landed = |at: u32| landed_at[(at as usize).min(landed_at.len() - 1)];
            for ((leaf, i), tag) in list.painted().zip(&capture.hits) {
                let at = landed(leaf.entries[i as usize].at);
                for route in tag.routes.iter().filter(admits).copied() {
                    output.hits.append_entry(leaf, i, at, place(tag, route));
                }
            }
            for chunk in list.chunks.iter().filter(|c| !c.fresh) {
                let Some(tag) = tag_at.get(chunk.at as usize).and_then(|&t| capture.primitives.get(t)) else { continue };
                for route in tag.routes.iter().filter(admits).copied() {
                    output.hits.append_copied(chunk, landed(chunk.at), place(tag, route));
                }
            }
        }
        self.segment_run_places(&mut output, id, ordinal, scale, extent, excluded);
        self.relay_segment(&mut output, map);
        self.segment_backdrops(&mut output, id, ordinal, scale, extent, excluded);
        output.finish();
        (output, first.map(|route| entry.unwrap_or(route)))
    }
}
