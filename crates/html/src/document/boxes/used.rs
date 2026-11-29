//! Used styles owned by the box tree: one shared value per (computed style, role).
//!
//! Layout derives a box's used style from its computed one (a spacer of a line
//! atom, the cell of a collapsed-border table). Writing through `BoxStyle` or
//! `SharedStyle::used_mut` copies the whole `Computed` for every box and every
//! frame. Boxes of one computed style (style sharing) and one role get the same
//! used style, so the tree keeps one value per pair, as Gecko keeps the
//! inheriting anonymous-box styles on their parent style.
//!
//! An entry lives as long as the computed value it is derived from: only a
//! holder of that value can look the entry up. The key is a weak reference
//! compared by address, so the table does not keep the value alive, and its
//! allocation, held by the weak count, cannot be reused for another value
//! while the entry exists. A base derived anew in every frame (the container
//! style of a frame's prepared copy) dies with its frame, and so does its entry.
//! Entries of dead bases are swept when the table has doubled since the last
//! sweep: the table stays within twice the entries some box can still reach,
//! at an amortized constant cost per insert.

use crate::style::computed::Computed;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::{Rc, Weak};

/// What a used style is derived for. Each role is a pure function of the
/// computed style it is derived from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum UsedRole {
    /// The spacer text run that holds an atomic inline's place in its line:
    /// no word or letter spacing (`render::paragraph::route::collect`).
    AtomSpacer,
    /// A table cell as the table places it (`layout::table::rows::cell_box`).
    Cell(CellUsed),
    /// A block that sets the orthogonal-flow limit of its descendants, as
    /// `f32` bits (`render::element::orthogonal`).
    OrthoLimit(u32),
}

/// The edits the table makes over a cell's style. They depend on the cell's
/// computed style and its place in the grid, so cells of one style in like
/// places share one used style.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub(crate) struct CellUsed {
    /// A spanning cell clipped to its row group shows no scroll overflow.
    pub(crate) clear_overflow: bool,
    /// Every column of the cell is collapsed.
    pub(crate) in_collapsed_columns: bool,
    /// The spanning minimum width in px, as `f32` bits.
    pub(crate) spanning_min: Option<u32>,
    /// The column resolves the authored width, not the box.
    pub(crate) clear_width: bool,
}

/// A computed value as a key: its allocation, by address, without holding
/// the value.
struct Base(Weak<Computed>);

impl PartialEq for Base {
    fn eq(&self, other: &Self) -> bool {
        Weak::ptr_eq(&self.0, &other.0)
    }
}

impl Eq for Base {}

impl std::hash::Hash for Base {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        std::ptr::hash(Weak::as_ptr(&self.0), state);
    }
}

#[derive(Default)]
pub(crate) struct UsedStyles {
    table: RefCell<HashMap<(Base, UsedRole), Rc<Computed>>>,
    /// Entries left by the last sweep.
    swept: Cell<usize>,
}

impl UsedStyles {
    /// The used style of `role` already derived over `base`, if any.
    pub(crate) fn find(&self, base: &Rc<Computed>, role: UsedRole) -> Option<Rc<Computed>> {
        let key = (Base(Rc::downgrade(base)), role);
        self.table.borrow().get(&key).cloned()
    }

    /// Keep `used`, derived for `role` over `base` by its owner (layout or
    /// render writes it once), for the next box of the same style and role.
    pub(crate) fn insert(&self, base: &Rc<Computed>, role: UsedRole, used: Rc<Computed>) {
        let mut table = self.table.borrow_mut();
        if table.len() > 2 * self.swept.get() {
            table.retain(|(base, _), _| base.0.strong_count() > 0);
            self.swept.set(table.len());
        }
        table.insert((Base(Rc::downgrade(base)), role), used);
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.table.borrow().len()
    }

    #[cfg(feature = "heap-report")]
    pub(crate) fn heap_size(&self) -> usize {
        // The table and one header per used value; their groups are shared
        // with the computed styles (written groups are the few the role sets).
        let table = self.table.borrow();
        table.capacity() * size_of::<((Base, UsedRole), Rc<Computed>)>()
            + table.len() * size_of::<Computed>()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style::values::value::Len;

    fn spacer(table: &UsedStyles, base: &Rc<Computed>) -> Rc<Computed> {
        table.find(base, UsedRole::AtomSpacer).unwrap_or_else(|| {
            let mut used = (**base).clone();
            used.inh.text_flow.letter_spacing = Some(Len::Px(0.0));
            let used = Rc::new(used);
            table.insert(base, UsedRole::AtomSpacer, used.clone());
            used
        })
    }

    #[test]
    fn one_value_per_computed_style_and_role() {
        let table = UsedStyles::default();
        let base = Rc::new(Computed::default());
        let a = spacer(&table, &base);
        let b = table.find(&base, UsedRole::AtomSpacer).unwrap();
        assert!(Rc::ptr_eq(&a, &b));
        assert_eq!(a.inh.text_flow.letter_spacing, Some(Len::Px(0.0)));
        assert_eq!(base.inh.text_flow.letter_spacing, None);
        assert!(table.find(&base, UsedRole::OrthoLimit(0)).is_none());
        let other = Rc::new(Computed::default());
        let c = spacer(&table, &other);
        assert!(!Rc::ptr_eq(&a, &c));
        assert_eq!(table.len(), 2);
    }

    #[test]
    fn the_table_does_not_keep_its_bases_alive() {
        let table = UsedStyles::default();
        let base = Rc::new(Computed::default());
        spacer(&table, &base);
        assert_eq!(Rc::strong_count(&base), 1, "only the box holds its style");
    }

    #[test]
    fn bases_of_past_frames_leave_the_table_and_held_ones_stay() {
        let table = UsedStyles::default();
        let kept = Rc::new(Computed::default());
        let first = spacer(&table, &kept);
        // Every frame derives its container styles anew; their spacers are
        // unreachable once the frame drops them.
        for _ in 0..10_000 {
            let frame = Rc::new(Computed::default());
            spacer(&table, &frame);
            assert!(table.len() <= 3, "{} entries for 2 live bases", table.len());
        }
        let again = table.find(&kept, UsedRole::AtomSpacer).unwrap();
        assert!(Rc::ptr_eq(&first, &again));
    }
}
