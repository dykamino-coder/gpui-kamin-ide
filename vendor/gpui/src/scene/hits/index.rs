//! KaminIDE patch: the index of a hit leaf — a packed R-tree (sort-tile-
//! recursive) of its entries' rectangles, built once at the first query and
//! never changed: a leaf is immutable. A query walks down from the root
//! through the nodes whose bounds hold the point and returns the entries
//! there (`containing`), O(log n + hits); the query orders them itself.

use super::{HitEntry, hit_counters};
use crate::{Bounds, Point, ScaledPixels};

/// Children per node.
const FAN: usize = 16;

#[derive(Clone, Copy, Debug)]
struct Node {
    bounds: [f32; 4],
    /// Children: nodes of the next level, or entries at the lowest level.
    first: u32,
    count: u32,
}

/// The tree: levels from the leaves up, the last holds the root.
pub(crate) struct Index {
    levels: Vec<Vec<Node>>,
    /// Entry indices in leaf order.
    order: Vec<u32>,
}

fn edges(b: &Bounds<ScaledPixels>) -> [f32; 4] {
    let (x, y) = (b.origin.x.0, b.origin.y.0);
    [x, y, x + b.size.width.0, y + b.size.height.0]
}

fn union(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
}

fn holds(b: &[f32; 4], x: f32, y: f32) -> bool {
    x >= b[0] && y >= b[1] && x < b[2] && y < b[3]
}

/// Group `items` (bounds, child) into nodes of `FAN` by sort-tile-recursive packing.
fn pack(mut items: Vec<([f32; 4], u32)>) -> (Vec<Node>, Vec<u32>) {
    let n = items.len();
    let nodes = n.div_ceil(FAN);
    let slices = (nodes as f64).sqrt().ceil().max(1.) as usize;
    let per_slice = slices * FAN;
    let center = |b: &[f32; 4], axis: usize| b[axis] + b[axis + 2];
    items.sort_by(|a, b| center(&a.0, 0).total_cmp(&center(&b.0, 0)));
    for slice in items.chunks_mut(per_slice) {
        slice.sort_by(|a, b| center(&a.0, 1).total_cmp(&center(&b.0, 1)));
    }
    let mut out = Vec::with_capacity(nodes);
    let mut order = Vec::with_capacity(n);
    for group in items.chunks(FAN) {
        let bounds = group.iter().map(|(b, _)| *b).reduce(union).unwrap_or_default();
        out.push(Node { bounds, first: order.len() as u32, count: group.len() as u32 });
        order.extend(group.iter().map(|(_, c)| *c));
    }
    (out, order)
}

impl Index {
    pub(crate) fn build(entries: &[HitEntry]) -> Self {
        let items = entries.iter().enumerate().map(|(i, e)| (edges(&e.rect), i as u32)).collect();
        let (mut level, order) = pack(items);
        let mut levels = Vec::new();
        // Upper levels index the nodes below them: a node's children are a
        // run of the level below, so their order there is rewritten.
        while level.len() > 1 {
            let items: Vec<_> = level.iter().enumerate().map(|(i, n)| (n.bounds, i as u32)).collect();
            let (up, below) = pack(items);
            let reordered: Vec<Node> = below.iter().map(|&i| level[i as usize]).collect();
            levels.push(reordered);
            level = up;
        }
        levels.push(level);
        let index = Self { levels, order };
        hit_counters::add(&hit_counters::INDEX_BUILDS, 1);
        hit_counters::add(&hit_counters::INDEX_BYTES, index.bytes() as u64);
        index
    }

    pub(crate) fn bytes(&self) -> usize {
        self.order.capacity() * 4 + self.levels.iter().map(|l| l.capacity() * size_of::<Node>()).sum::<usize>()
    }

    /// The entries of `entries` (those it was built from) whose rectangle
    /// holds `p`, in no order: a lowest node whose bounds hold the point
    /// gives only those of its entries that hold it too.
    pub(crate) fn containing(&self, entries: &[HitEntry], p: Point<ScaledPixels>, out: &mut Vec<u32>) {
        let (x, y) = (p.x.0, p.y.0);
        let Some(top) = self.levels.len().checked_sub(1) else { return };
        let mut stack: Vec<(usize, u32)> = Vec::new();
        for (i, node) in self.levels[top].iter().enumerate() {
            if holds(&node.bounds, x, y) {
                stack.push((top, i as u32));
            }
        }
        while let Some((level, i)) = stack.pop() {
            let node = self.levels[level][i as usize];
            let children = node.first..node.first + node.count;
            if level == 0 {
                let held = children.map(|c| self.order[c as usize]).filter(|&e| entries[e as usize].rect.contains(&p));
                out.extend(held);
                continue;
            }
            for c in children {
                if holds(&self.levels[level - 1][c as usize].bounds, x, y) {
                    stack.push((level - 1, c));
                }
            }
        }
    }
}
