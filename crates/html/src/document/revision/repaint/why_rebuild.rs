//! The rebuild ledger of a restyle plan that holds
//! (`kamin_style::journal::rebuild`): the elements whose style the plan
//! computed again, and the paint values it writes in place. Boxes it builds
//! again are recorded where `rebox` builds them and dropped layout records
//! where the rebase drops them; a refused plan records nothing (`Pending`).

use super::Restyle;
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
