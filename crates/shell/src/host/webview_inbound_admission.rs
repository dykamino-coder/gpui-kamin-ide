//! Общая квота активной работы: завершённые квитанции не занимают слоты очереди.
use super::{Address, MAX_BODY, MAX_PENDING, Queue};
use std::time::{Duration, Instant};

pub(super) fn accept(queue: &mut Queue, address: &Address, size: usize, notice: bool) -> bool {
    // Tickets prevent a continuously publishing owner from stealing every freed slot.
    queue.waiting.retain(|(key, at, _)| {
        at.elapsed() < Duration::from_secs(30) && (key.0 != address.0 || key.1 == address.1)
    });
    if !notice {
        if !queue.waiting.iter().any(|(key, _, _)| key == address) {
            if queue.waiting.len() >= 512 {
                return false;
            }
            queue
                .waiting
                .push_back((address.clone(), Instant::now(), size));
        }
        let bytes: usize = queue.entries.values().map(|entry| entry.bytes).sum();
        let active = queue
            .entries
            .values()
            .filter(|entry| !entry.notice && entry.result == "pending")
            .count();
        let first_eligible = queue.waiting.iter().find(|(key, _, size)| {
            let own: usize = queue
                .entries
                .iter()
                .filter(|(entry_key, _)| entry_key.0 == key.0)
                .map(|(_, e)| e.bytes)
                .sum();
            bytes + size <= MAX_PENDING && own + size <= MAX_BODY && active < 512
        });
        if first_eligible.is_none_or(|(key, _, _)| key != address) {
            return false;
        }
    }
    queue.waiting.retain(|(key, _, _)| key != address);
    // Normal controls and payload have the same bounded owner lifetime.
    queue
        .entries
        .retain(|(key, revision), _| key != &address.0 || *revision == address.1);
    // A notice reserves a small, separate control slot. Never retain its original body.
    if notice
        && !queue.entries.contains_key(address)
        && queue
            .entries
            .values()
            .filter(|entry| entry.notice && entry.result == "pending")
            .count()
            >= 512
    {
        return false;
    }
    true
}
