//! Bounded byte-budget LRU cache shared across daemon and client image stores.

use std::{
    collections::{HashMap, VecDeque},
    hash::Hash,
};

pub const DEFAULT_IMAGE_CACHE_ENTRIES: usize = 256;
pub const DEFAULT_IMAGE_CACHE_BYTES: usize = 128 * 1024 * 1024;

struct Entry<V> {
    value: V,
    bytes: usize,
    tick: u64,
}

/// Byte- and entry-bounded LRU cache using lazy-compact order queue.
pub struct ByteLruCache<K, V> {
    map: HashMap<K, Entry<V>>,
    order: VecDeque<(K, u64)>,
    total_bytes: usize,
    max_entries: usize,
    max_bytes: usize,
    clock: u64,
}

impl<K: Eq + Hash + Clone, V> ByteLruCache<K, V> {
    pub fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            total_bytes: 0,
            max_entries,
            max_bytes,
            clock: 0,
        }
    }

    pub fn get(&mut self, key: &K) -> Option<&V> {
        let tick = self.next_tick();
        {
            let entry = self.map.get_mut(key)?;
            entry.tick = tick;
            self.order.push_back((key.clone(), tick));
        }
        self.maybe_compact();
        self.map.get(key).map(|entry| &entry.value)
    }

    pub fn insert(&mut self, key: K, value: V, bytes: usize) {
        if bytes > self.max_bytes || self.max_entries == 0 {
            return;
        }
        if let Some(old) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
        }
        while self.map.len() >= self.max_entries
            || self.total_bytes.saturating_add(bytes) > self.max_bytes
        {
            if !self.evict_lru() {
                break;
            }
        }
        let tick = self.next_tick();
        self.total_bytes = self.total_bytes.saturating_add(bytes);
        self.map.insert(key.clone(), Entry { value, bytes, tick });
        self.order.push_back((key, tick));
        self.maybe_compact();
    }

    pub fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
        self.total_bytes = 0;
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.map.len()
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }

    #[cfg(test)]
    pub fn bytes(&self) -> usize {
        self.total_bytes
    }

    fn next_tick(&mut self) -> u64 {
        self.clock = self.clock.wrapping_add(1).max(1);
        self.clock
    }

    fn evict_lru(&mut self) -> bool {
        while let Some((key, tick)) = self.order.pop_front() {
            let matches = self.map.get(&key).is_some_and(|entry| entry.tick == tick);
            if matches && let Some(removed) = self.map.remove(&key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
                return true;
            }
        }
        false
    }

    fn maybe_compact(&mut self) {
        if self.order.len() > self.map.len().saturating_mul(4).max(64) {
            self.order
                .retain(|(k, tick)| self.map.get(k).is_some_and(|e| e.tick == *tick));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ByteLruCache;

    #[test]
    fn evicts_least_recently_used_by_byte_and_entry_budget() {
        let mut cache = ByteLruCache::new(4, 100);
        cache.insert("a", 1, 40);
        cache.insert("b", 2, 40);
        // Touch "a" so "b" becomes LRU.
        assert_eq!(cache.get(&"a"), Some(&1));
        cache.insert("c", 3, 40);
        assert_eq!(cache.get(&"b"), None);
        assert_eq!(cache.get(&"a"), Some(&1));
        assert_eq!(cache.get(&"c"), Some(&3));
        assert_eq!(cache.bytes(), 80);
        assert_eq!(cache.len(), 2);

        // Oversized item is skipped without evicting live entries.
        cache.insert("huge", 9, 200);
        assert_eq!(cache.len(), 2);
        assert_eq!(cache.bytes(), 80);
    }
}
