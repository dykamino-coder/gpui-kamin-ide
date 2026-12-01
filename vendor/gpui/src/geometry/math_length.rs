//! KaminIDE patch: a CSS math function over a percentage basis as a layout
//! length (`DefiniteLength::Math`).
//!
//! `min()`, `max()`, `clamp()` and the other math functions of css-values-4
//! §10 keep a percentage until used-value time, and with a comparison in
//! them the value is not a linear `calc(<px> + <fraction>)`
//! (`DefiniteLength::Calc`): `max(24px, 50% - 630px)` needs the basis first.
//! The host supplies the expression as an evaluator from a basis in logical
//! pixels to a length in logical pixels; layout calls it with the basis
//! (`taffy::tree::calc_eval_handle`).
//!
//! `DefiniteLength` is `Copy`, so the evaluator lives in an interning table
//! and the length holds its index. The host's key names the expression (a hash
//! of its content): equal keys share one entry, so styling the same page again
//! adds nothing, and the table grows only with distinct expressions.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

/// An evaluator of a math function: basis in logical pixels to a length in
/// logical pixels.
pub type MathEval = Arc<dyn Fn(f32) -> f32 + Send + Sync>;

/// A math function length: the index of its evaluator (`MathLength::intern`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct MathLength(u32);

#[derive(Default)]
struct Table {
    index: HashMap<u64, u32>,
    entries: Vec<(u64, MathEval)>,
}

fn table() -> &'static Mutex<Table> {
    static TABLE: OnceLock<Mutex<Table>> = OnceLock::new();
    TABLE.get_or_init(Default::default)
}

fn lock() -> std::sync::MutexGuard<'static, Table> {
    table().lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl MathLength {
    /// The length of the expression named `key`; `eval` is stored only for a
    /// key not interned yet (an equal key is the same expression).
    pub fn intern(key: u64, eval: impl Fn(f32) -> f32 + Send + Sync + 'static) -> Self {
        let mut table = lock();
        if let Some(&at) = table.index.get(&key) {
            return Self(at);
        }
        let at = u32::try_from(table.entries.len()).expect("math length table overflow");
        table.entries.push((key, Arc::new(eval)));
        table.index.insert(key, at);
        Self(at)
    }

    /// The key the length was interned under.
    pub fn key(self) -> u64 {
        lock().entries[self.0 as usize].0
    }

    /// Its evaluator.
    pub fn evaluator(self) -> MathEval {
        lock().entries[self.0 as usize].1.clone()
    }

    /// The length for a basis in logical pixels.
    pub fn eval(self, basis: f32) -> f32 {
        (self.evaluator())(basis)
    }

    /// This length plus `delta` logical pixels (a scrollbar gutter, a holder
    /// offset).
    pub fn plus(self, delta: f32) -> Self {
        if delta == 0.0 {
            return self;
        }
        let f = self.evaluator();
        Self::intern(mix(self.key(), u64::from(delta.to_bits()) | 1 << 40), move |b| {
            f(b) + delta
        })
    }
}

impl std::ops::Neg for MathLength {
    type Output = Self;

    fn neg(self) -> Self {
        let f = self.evaluator();
        Self::intern(mix(self.key(), 2 << 40), move |b| -f(b))
    }
}

/// A key derived from `key` by an operation tag (`plus`, `neg`).
fn mix(key: u64, tag: u64) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (key, tag).hash(&mut h);
    h.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_keys_share_an_entry_and_evaluate_with_the_basis() {
        let key = 0x5eed_0001;
        let a = MathLength::intern(key, |b| (0.5 * b - 630.0).max(24.0));
        let b = MathLength::intern(key, |_| unreachable!("an equal key is not stored again"));
        assert_eq!(a, b);
        assert_eq!(a.eval(2000.0), 370.0);
        assert_eq!(a.eval(800.0), 24.0);
        assert_eq!((-a).eval(2000.0), -370.0);
        assert_eq!(a.plus(15.0).eval(2000.0), 385.0);
        assert_eq!(a.plus(15.0), a.plus(15.0));
        assert_eq!(a.plus(0.0), a);
    }
}
