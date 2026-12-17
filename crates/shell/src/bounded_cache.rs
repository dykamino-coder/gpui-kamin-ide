//! Ограниченный LRU-кэш строковых ключей; вытеснение освобождает значение.

use std::collections::HashMap;

pub(crate) struct BoundedCache<V> {
    entries: HashMap<String, (V, u64)>,
    capacity: usize,
    max_key_bytes: usize,
    clock: u64,
}

impl<V> BoundedCache<V> {
    pub(crate) fn new(capacity: usize, max_key_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            capacity,
            max_key_bytes,
            clock: 0,
        }
    }

    pub(crate) fn get(&mut self, key: &str) -> Option<&V> {
        let entry = self.entries.get_mut(key)?;
        self.clock = self.clock.saturating_add(1);
        entry.1 = self.clock;
        Some(&entry.0)
    }

    pub(crate) fn insert(&mut self, key: &str, value: V) {
        if self.capacity == 0 || key.len() > self.max_key_bytes {
            return;
        }
        if !self.entries.contains_key(key) && self.entries.len() == self.capacity {
            let oldest = self
                .entries
                .iter()
                .min_by_key(|(_, (_, age))| *age)
                .map(|(key, _)| key.clone());
            if let Some(oldest) = oldest {
                self.entries.remove(&oldest);
            }
        }
        self.clock = self.clock.saturating_add(1);
        self.entries.insert(key.to_owned(), (value, self.clock));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn unique_keys_plateau_and_eviction_releases_values() {
        let mut cache = BoundedCache::new(32, 64);
        let first = Arc::new(vec![0_u8; 4096]);
        let weak = Arc::downgrade(&first);
        cache.insert("first", first);
        for index in 0..10_000 {
            cache.insert(&index.to_string(), Arc::new(vec![0; 4096]));
            assert!(cache.entries.len() <= 32);
        }
        assert_eq!(cache.entries.len(), 32);
        assert!(weak.upgrade().is_none());
    }

    #[test]
    fn hot_entries_survive_and_failures_are_cached() {
        let mut cache = BoundedCache::new(2, 16);
        cache.insert("hot", None::<u8>);
        cache.insert("cold", Some(1));
        assert_eq!(cache.get("hot"), Some(&None));
        cache.insert("new", Some(2));
        assert!(cache.get("cold").is_none());
        assert_eq!(cache.get("hot"), Some(&None));
        cache.insert("oversized-key-is-not-retained", Some(3));
        assert_eq!(cache.entries.len(), 2);
    }
}
