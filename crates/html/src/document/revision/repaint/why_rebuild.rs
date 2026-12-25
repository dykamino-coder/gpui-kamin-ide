//! The rebuild ledger of a restyle plan that holds
//! (`kamin_style::journal::rebuild`): the elements whose style the plan
//! computed again, the paint values it writes in place, the elements whose
//! layout values changed and the subtrees whose boxes it builds again, each
//! with the style group or structural cause that decided it. Dropped layout
//! records are recorded where the rebase drops them; a refused plan records
//! nothing (`Pending`).

use super::Restyle;
use super::levels::Levels;
use super::rebox::{Reboxed, within};
use crate::style::computed::Damage;
use kamin_style::journal::{Work, rebuild};
use std::collections::HashMap;

/// Record the work of an accepted plan; nothing while the journal is off.
pub(super) fn applied(restyled: u64, restyles: &HashMap<u64, Restyle>) {
    if !crate::why::enabled() || restyled == 0 {
        return;
    }
    rebuild(Work::Style, 0, restyled, "restyle", || {
        format!("{restyled} elements' style computed again")
    });
    for (&id, r) in restyles.iter().filter(|(_, r)| r.damage.0 == Damage::Paint) {
        rebuild(Work::Paint, id, 1, r.damage.1, || format!("<{}>", r.tag));
    }
}

/// Record the layout restyles and the rebuilt units of an accepted plan: a
/// unit names the causes of the roots it holds (the group of a layout
/// restyle, the cause of a box change).
pub(super) fn reboxed(levels: &Levels, reboxed: &Reboxed) {
    if !crate::why::enabled() {
        return;
    }
    let layout = levels
        .restyles
        .iter()
        .filter(|(_, r)| r.damage.0 == Damage::Layout);
    let mut roots: Vec<_> = (levels.deeper.iter()).map(|d| (&d.handle, d.why)).collect();
    for (&id, r) in layout {
        rebuild(Work::Layout, id, 1, r.damage.1, || format!("<{}>", r.tag));
        roots.push((&r.handle, r.damage.1));
    }
    for u in &reboxed.0 {
        let mut whys: Vec<&str> = (roots.iter())
            .filter(|(handle, _)| within(handle, &u.handle))
            .map(|&(_, why)| why)
            .collect();
        whys.sort_unstable();
        whys.dedup();
        let reason = whys.first().copied().unwrap_or("rebox");
        let (n, ids) = (u.node.node_id, u.ids.len() as u64);
        rebuild(Work::Build, n, ids, reason, || {
            let tag = super::super::adopt::tag_of(&u.handle);
            format!("<{tag}> rebuilds its boxes: {}", whys.join(", "))
        });
    }
}
