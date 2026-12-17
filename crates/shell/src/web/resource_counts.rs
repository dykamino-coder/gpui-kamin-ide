//! Размеры принадлежащих вью коллекций; poisoned lock обозначается null, не нулём.
use serde_json::{Value, json};

pub(crate) fn snapshot() -> Value {
    let [frames, retired_frames, cooling_frames] = super::frames::resource_counts();
    let [popup_rects, popup_incoming, popup_slots, popup_software] =
        super::popup::resource_counts();
    let [texture_slots, dead_tiles] = super::shared_texture::resource_counts();
    let [incoming_textures, incoming_damage] = super::shared_texture::incoming_counts();
    json!({
        "frames": frames, "retired_frames": retired_frames, "cooling_frames": cooling_frames,
        "popup_rects": popup_rects, "popup_incoming": popup_incoming,
        "popup_slots": popup_slots, "popup_software": popup_software,
        "texture_slots": texture_slots, "dead_tiles": dead_tiles,
        "incoming_textures": incoming_textures, "incoming_damage": incoming_damage,
        "pending_pulls": super::PULL_PENDING.lock().ok().map(|m| m.len())
    })
}
