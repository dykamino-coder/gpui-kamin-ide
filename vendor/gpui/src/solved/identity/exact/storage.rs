//! Pass-local indices share box/fragment owners; probes are released at acceptance.

use super::LayoutFragmentIdentity;
use collections::FxHashMap;

const PROBE: u32 = 1 << 31;

#[derive(Clone, Copy, Hash, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Edge {
    pub parent: u32,
    pub role: u8,
    pub argument: u64,
    pub ordinal: u32,
}

#[derive(Clone, Copy)]
pub(super) struct Local { owner: u32, local: u32 }
struct Owner { key: u64, fragment: u32, next: u32 }

#[derive(Default)]
pub(crate) struct Names {
    frozen: bool,
    roots: FxHashMap<(u64, u32), u32>,
    edges: FxHashMap<Edge, u32>,
    accepted_edges: Box<[(Edge, u32)]>,
    pub(super) identities: Vec<Local>,
    probes: Vec<Local>,
    owners: Vec<Owner>,
    paths: FxHashMap<(u64, Vec<u64>), u32>,
    fragments: FxHashMap<u64, u32>,
}

impl Names {
    pub(crate) fn is_probe(id: u64) -> bool { id & u64::from(PROBE) != 0 }

    pub(super) fn root(&mut self, owner: u64, fragment: u32) -> u64 {
        if let Some(&id) = self.roots.get(&(owner, fragment)) { return u64::from(id); }
        if self.frozen { return 0; }
        let index = u32::try_from(self.owners.len()).expect("fragment owners exhausted");
        self.owners.push(Owner { key: owner, fragment, next: 0 });
        let id = self.push(Local { owner: index, local: 0 }, owner == 0 && fragment == u32::MAX);
        self.roots.insert((owner, fragment), id);
        u64::from(id)
    }

    fn push(&mut self, identity: Local, probe: bool) -> u32 {
        let entries = if probe { &mut self.probes } else { &mut self.identities };
        let id = u32::try_from(entries.len() + 1).expect("local identities exhausted");
        assert!(id < PROBE, "local identities exhausted");
        entries.push(identity);
        id | if probe { PROBE } else { 0 }
    }

    fn local(&self, id: u32) -> Option<Local> {
        let entries = if id & PROBE != 0 { &self.probes } else { &self.identities };
        entries.get((id & !PROBE).checked_sub(1)? as usize).copied()
    }

    pub(super) fn edge(&mut self, edge: Edge) -> u64 {
        if self.frozen {
            return self.accepted_edges.binary_search_by_key(&edge, |(key, _)| *key)
                .map_or(0, |at| u64::from(self.accepted_edges[at].1));
        }
        if let Some(&id) = self.edges.get(&edge) { return u64::from(id); }
        let Some(mut identity) = self.local(edge.parent) else { return 0; };
        let owner = &mut self.owners[identity.owner as usize];
        owner.next = owner.next.checked_add(1).expect("fragment local identity exhausted");
        identity.local = owner.next;
        let id = self.push(identity, edge.parent & PROBE != 0);
        self.edges.insert(edge, id);
        u64::from(id)
    }

    pub(crate) fn identity(&self, id: u64) -> Option<LayoutFragmentIdentity> {
        let local = self.local(u32::try_from(id).ok()?)?;
        let owner = &self.owners[local.owner as usize];
        Some(LayoutFragmentIdentity { owner: owner.key, fragment: owner.fragment, local: local.local })
    }

    pub(super) fn fragment_number(&mut self, owner: u64, path: &[u64]) -> u32 {
        let key = (owner, path.to_vec());
        if let Some(&number) = self.paths.get(&key) { return number; }
        if self.frozen { return u32::MAX; }
        let next = self.fragments.entry(owner).or_default();
        *next = next.checked_add(1).expect("fragment number exhausted");
        let number = *next;
        self.paths.insert(key, number);
        number
    }

    pub(crate) fn freeze(&mut self) {
        if self.frozen { return; }
        let mut edges: Vec<_> = self.edges.drain().filter(|(_, id)| id & PROBE == 0).collect();
        edges.sort_unstable_by_key(|(key, _)| *key);
        self.accepted_edges = edges.into_boxed_slice();
        self.edges = FxHashMap::default();
        self.probes = Vec::new();
        self.fragments = FxHashMap::default();
        self.roots.retain(|_, id| *id & PROBE == 0);
        self.roots.shrink_to_fit();
        self.identities.shrink_to_fit();
        self.owners.shrink_to_fit();
        self.paths.shrink_to_fit();
        self.frozen = true;
    }

    pub(crate) fn heap_report(&self, sink: &mut crate::heap_report::HeapSink) {
        use crate::heap_report::{table, vec, boxed};
        let path = "layout/solved/identities";
        table::<((u64, u32), u32)>(sink, path, self.roots.capacity());
        table::<(Edge, u32)>(sink, path, self.edges.capacity());
        boxed(sink, path, &*self.accepted_edges);
        vec(sink, path, &self.identities);
        vec(sink, path, &self.probes);
        vec(sink, path, &self.owners);
        table::<((u64, Vec<u64>), u32)>(sink, path, self.paths.capacity());
        table::<(u64, u32)>(sink, path, self.fragments.capacity());
        for (_, path) in self.paths.keys() { vec(sink, "layout/solved/fragment-addresses", path); }
    }
}
