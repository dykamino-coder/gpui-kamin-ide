//! The rebuild ledger of a restyle (`kamin_style::journal::rebuild`): each
//! element whose style a batch changed, by what its damage makes the frame
//! do — paint values written in place, a layout, or (a `deeper` element) a
//! rebuild of its boxes, whose units `rebox` records — with the style group
//! or structural cause that decided it.

use super::levels::Levels;
use crate::style::computed::Damage;
use kamin_style::journal::{Work, rebuild};

/// Record the decisions of `levels`; nothing while the journal is off.
pub(super) fn levels(levels: &Levels) {
    if !crate::why::enabled() {
        return;
    }
    for (&id, r) in &levels.restyles {
        let work = match r.damage.0 {
            Damage::Layout | Damage::Rebox => Work::Layout,
            _ => Work::Paint,
        };
        rebuild(work, id, 1, r.damage.1, || format!("<{}>", r.tag));
    }
    for d in &levels.deeper {
        let tag = super::super::adopt::tag_of(&d.handle);
        rebuild(Work::Style, 0, 1, d.why, || {
            format!("<{tag}> rebuilds its boxes")
        });
    }
}
