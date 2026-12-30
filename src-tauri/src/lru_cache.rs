use std::collections::{HashMap, VecDeque};
use std::hash::Hash;
use std::sync::Mutex;

struct Entry<V> {
    value: V,
    gen: u64,
}

struct Inner<K, V> {
    map: HashMap<K, Entry<V>>,
    order: VecDeque<(K, u64)>,
    next_gen: u64,
    cap: usize,
}

/// Thread-safe bounded LRU cache with O(1) amortized get/insert and no panicking unwraps.
pub struct BoundedLru<K, V> {
    inner: Mutex<Inner<K, V>>,
}

impl<K: Eq + Hash + Clone, V: Clone> BoundedLru<K, V> {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(1);
        Self {
            inner: Mutex::new(Inner {
                map: HashMap::with_capacity(cap.min(256)),
                order: VecDeque::with_capacity(cap.min(256)),
                next_gen: 1,
                cap,
            }),
        }
    }

    pub fn get(&self, key: &K) -> Option<V> {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let next_gen = g.next_gen;
        g.next_gen = g.next_gen.wrapping_add(1);
        let val = {
            let entry = g.map.get_mut(key)?;
            entry.gen = next_gen;
            entry.value.clone()
        };
        g.order.push_back((key.clone(), next_gen));
        if g.order.len() > g.cap.saturating_mul(4) {
            Self::compact_order(&mut g);
        }
        Some(val)
    }

    pub fn insert(&self, key: K, value: V) {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let next_gen = g.next_gen;
        g.next_gen = g.next_gen.wrapping_add(1);
        g.map.insert(key.clone(), Entry { value, gen: next_gen });
        g.order.push_back((key, next_gen));

        while g.map.len() > g.cap {
            let Some((old_k, old_gen)) = g.order.pop_front() else {
                break;
            };
            let should_remove = g.map.get(&old_k).is_some_and(|e| e.gen == old_gen);
            if should_remove {
                g.map.remove(&old_k);
            }
        }
        if g.order.len() > g.cap.saturating_mul(4) {
            Self::compact_order(&mut g);
        }
    }

    pub fn remove(&self, key: &K) {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if g.map.remove(key).is_some() {
            Self::compact_if_sparse(&mut g);
        }
    }

    pub fn retain<F: FnMut(&K, &V) -> bool>(&self, mut f: F) {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.map.retain(|k, e| f(k, &e.value));
        Self::compact_if_sparse(&mut g);
    }

    /// Drops tombstones left behind by `remove` / `retain` once they outnumber live entries.
    fn compact_if_sparse(g: &mut Inner<K, V>) {
        if g.order.len() > g.map.len().saturating_mul(4).max(64) {
            Self::compact_order(g);
        }
    }

    pub fn clear(&self) {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.map.clear();
        g.order.clear();
    }

    #[cfg(test)]
    pub fn contains_key(&self, key: &K) -> bool {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.map.contains_key(key)
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.map.is_empty()
    }

    fn compact_order(g: &mut Inner<K, V>) {
        let mut live: Vec<(u64, K)> = g
            .map
            .iter()
            .map(|(k, e)| (e.gen, k.clone()))
            .collect();
        live.sort_by_key(|(gen, _)| *gen);
        g.order.clear();
        for (gen, k) in live {
            g.order.push_back((k, gen));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evicts_least_recently_used_item() {
        let lru = BoundedLru::new(2);
        lru.insert("a".to_string(), 1);
        lru.insert("b".to_string(), 2);
        assert_eq!(lru.get(&"a".to_string()), Some(1)); // 'a' refreshed; 'b' is now LRU
        lru.insert("c".to_string(), 3);
        assert_eq!(lru.get(&"b".to_string()), None);
        assert_eq!(lru.get(&"a".to_string()), Some(1));
        assert_eq!(lru.get(&"c".to_string()), Some(3));
    }

    #[test]
    fn removing_entries_does_not_leak_order_records() {
        let lru = BoundedLru::new(1000);
        for i in 0..900 {
            lru.insert(i, i);
        }
        lru.retain(|k, _| *k < 3);
        assert!(lru.inner.lock().unwrap().order.len() <= 64);
        assert_eq!(lru.get(&2), Some(2));
    }
}
