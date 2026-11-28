//! Explain a composition group refused in a record's deferred pass.

use super::*;

impl Window {
    pub(in crate::window) fn deferred_groups_refusal_detail(&self, range: &Range<PrepaintStateIndex>, source: &Scene) -> Option<String> {
        let frame = &self.rendered_frame;
        let mut nodes: Vec<_> = frame.scroll_nodes[range.start.scroll_nodes_index..range.end.scroll_nodes_index].iter().map(|node| node.id).collect();
        let mut draws: Vec<_> = (range.start.deferred_draws_index..range.end.deferred_draws_index).collect();
        let mut next = 0;
        while let Some(&index) = draws.get(next) {
            next += 1;
            let pre = &frame.deferred_draws[index].prepaint_range;
            nodes.extend(frame.scroll_nodes[pre.start.scroll_nodes_index..pre.end.scroll_nodes_index].iter().map(|node| node.id));
            draws.extend(pre.start.deferred_draws_index..pre.end.deferred_draws_index);
        }
        for index in draws {
            let draw = &frame.deferred_draws[index];
            let scene = if draw.local { source } else { &frame.scene };
            let painted = draw.paint_range.start.scene_index..draw.paint_range.end.scene_index;
            let labels = scene.group_labels(painted, draw.groups.clone());
            for (offset, label) in labels.iter().enumerate() {
                let at = draw.groups.start + offset;
                if scene.groups_scrollable(at..at + 1, &[*label], |id| nodes.contains(&id)) {
                    continue;
                }
                let group = &scene.groups[at];
                let inner = &group.scene;
                let unknown: Vec<_> = inner.scroll.marks.iter().filter(|mark| !nodes.contains(&mark.node)).map(|mark| mark.node).collect();
                let check = inner.scroll_refusal_detail(std::iter::once(0..inner.paint_operations.len()));
                let number = (at + 1) as u32;
                use crate::scene::{PaintOperation as Op, Primitive as P};
                let locations: Vec<_> = scene.paint_operations.iter().enumerate().filter_map(|(op, command)| {
                    let surface = match command { Op::Primitive(P::Surface(s)) => Some(s), Op::Dormant(p) => match &**p { P::Surface(s) => Some(s), _ => None }, _ => None }?;
                    (surface.group == number).then(|| format!("command {op}, marked {}, dormant {}", scene.scroll.marks.iter().any(|mark| mark.op as usize == op), matches!(command, Op::Dormant(_))))
                }).collect();
                return Some(format!("deferred draw {index}, paint {}..{}, group {at}, label {label:?} at {locations:?}, local {}, scene {:?}, painted in {:?}, unknown nodes {unknown:?}: {}", draw.paint_range.start.scene_index, draw.paint_range.end.scene_index, draw.local, scene.scroll.space, draw.paint_space, check.unwrap_or_else(|| format!("{} marks in {} commands", inner.scroll.marks.len(), inner.paint_operations.len()))));
            }
        }
        None
    }
}
