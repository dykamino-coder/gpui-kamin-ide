//! Interned structural addresses, independent of producer visit order.
use std::collections::HashMap;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Address {
    parent: u32,
    component: u64,
    role: u32,
}

#[derive(Default)]
pub(crate) struct AddressBuilder {
    entries: HashMap<(u32, u64, u32), u32>,
}

impl AddressBuilder {
    pub(crate) fn intern(&mut self, addresses: &mut Vec<Address>, path: &[u64], local: u32) -> u32 {
        let mut parent = u32::MAX;
        for (component, role) in path
            .iter()
            .copied()
            .map(|c| (c, 0))
            .chain([(u64::from(local), 1)])
        {
            parent = *self
                .entries
                .entry((parent, component, role))
                .or_insert_with(|| {
                    let index = u32::try_from(addresses.len()).expect("structural address limit");
                    addresses.push(Address {
                        parent,
                        component,
                        role,
                    });
                    index
                });
        }
        parent
    }
}

pub(super) fn well_formed(addresses: &[Address]) -> bool {
    addresses.iter().enumerate().all(|(index, address)| {
        (address.parent == u32::MAX || (address.parent as usize) < index)
            && (address.role == 0 || address.role == 1 && address.component <= u64::from(u32::MAX))
    })
}

#[cfg(test)]
pub(super) fn resolve(addresses: &[Address], mut index: u32) -> Vec<(u64, u32)> {
    let mut path = Vec::new();
    while let Some(address) = addresses.get(index as usize) {
        path.push((address.component, address.role));
        index = address.parent;
    }
    path.reverse();
    path
}
