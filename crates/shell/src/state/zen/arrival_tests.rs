use super::*;

#[test]
fn one_ready_chat_does_not_wait_for_another() {
    let now = Instant::now();
    let mut quick = Arrival::new(now, Some(now));
    let mut slow = Arrival::new(now, Some(now));
    assert_eq!(quick.veil(now, true, true), 1.0);
    assert_eq!(quick.veil(now + FADE, true, true), 0.0);
    assert_eq!(slow.veil(now + FADE, false, true), 1.0);
    assert_eq!(slow.veil(now + FADE + PATIENCE, false, true), 1.0);
    assert_eq!(slow.veil(now + FADE * 2 + PATIENCE, false, true), 0.0);
}

#[test]
fn a_chat_has_one_sign_and_waits_from_the_moment_it_is_seen() {
    let mut zen = Zen::default();
    let now = Instant::now();
    zen.seen = (0..5).map(|i| chat_view_of(&i.to_string())).collect();
    let (first, last) = (zen.seen[0].clone(), zen.seen[4].clone());
    zen.queue_visible(now, |_| PanelLoad::Untracked);
    zen.start_pages(now);
    let later = now + PATIENCE;
    assert!(!zen.uncovers(later));
    zen.there.insert(first.clone(), (1, 1));
    zen.start_pages(later);
    // It stood behind three others, and its wait is not shorter for that.
    assert!(zen.waits_to_start(&last) && zen.covers(&last, later));
    assert_eq!(zen.waits_since(&last), Some(now));
    let slot = zen.late.get_mut(&first).unwrap();
    assert_eq!(slot.veil(later, true, true), 1.0);
    assert!(slot.covers(later) && !slot.covers(later + FADE));
    // The window draws every step of its going, and then none.
    assert!(zen.uncovers(later) && !zen.uncovers(later + FADE));
}

fn cold() -> Zen {
    let mut zen = Zen::default();
    let now = Instant::now();
    for id in ["a", "b", "c", "d", "e", "f"] {
        let view = chat_view_of(id);
        zen.seen.push(view.clone());
        zen.late.insert(view, Arrival::new(now, None));
    }
    zen
}

#[test]
fn chosen_first_even_at_the_end_then_refill_one_at_a_time() {
    let mut zen = cold();
    let now = Instant::now();
    let view = chat_view_of("f");
    zen.typing = Some("f".into());
    zen.start_pages(now);
    assert!(!zen.waits_to_start(&view));
    assert!(zen.waits_to_start(&chat_view_of("a")));
    zen.there.insert(view.clone(), (1, 1));
    zen.late.get_mut(&view).unwrap().veil(now, true, true);
    zen.start_pages(now);
    assert!(!zen.waits_to_start(&chat_view_of("a")));
    assert!(!zen.waits_to_start(&chat_view_of("c")));
    assert!(zen.waits_to_start(&chat_view_of("d")));
    zen.there.insert(chat_view_of("b"), (1, 1));
    zen.start_pages(now + FADE);
    assert!(!zen.waits_to_start(&chat_view_of("d")));
    assert!(zen.waits_to_start(&chat_view_of("e")));
}

#[test]
fn a_new_pick_starts_immediately_and_silent_pages_expire() {
    let mut zen = cold();
    let now = Instant::now();
    zen.typing = Some("a".into());
    zen.start_pages(now);
    zen.typing = Some("e".into());
    zen.start_pages(now);
    assert!(!zen.waits_to_start(&chat_view_of("e")));
    assert!(zen.waits_to_start(&chat_view_of("b")));
    // Process startup can take more than a second. A page gets
    // PATIENCE from document load, not from asking for its HTML.
    zen.start_pages(now + PATIENCE);
    assert!(zen.waits_to_start(&chat_view_of("b")));
    zen.start_pages(now + OPEN_LIMIT);
    assert!(!zen.waits_to_start(&chat_view_of("b")));
    assert!(zen.waits_to_start(&chat_view_of("f")));
    zen.start_pages(now + OPEN_LIMIT * 2);
    assert!(!zen.waits_to_start(&chat_view_of("f")));
    let last = zen.late.get_mut(&chat_view_of("f")).unwrap();
    assert_eq!(last.veil(now + OPEN_LIMIT * 2, false, false), 1.0);
    assert!(last.fading.is_none());
}

#[test]
fn an_offscreen_start_counts_until_it_answers() {
    let mut zen = cold();
    let now = Instant::now();
    zen.typing = Some("f".into());
    zen.start_pages(now);
    zen.seen.pop();
    zen.start_pages(now);
    assert!(zen.waits_to_start(&chat_view_of("c")));
    zen.there.insert(chat_view_of("f"), (1, 1));
    zen.start_pages(now);
    assert!(!zen.waits_to_start(&chat_view_of("c")));
    assert!(zen.waits_to_start(&chat_view_of("d")));
}

fn at(top: f32) -> Vec<String> {
    super::super::places::places(45, 1600.0, 900.0, 8.0)
        .chats
        .iter()
        .enumerate()
        .filter(|(_, p)| p.y + p.h >= top - 200.0 && p.y <= top + 1100.0)
        .map(|(i, _)| chat_view_of(&i.to_string()))
        .collect()
}

#[test]
fn scroll_with_45_chats_cannot_bypass_the_three_start_limit() {
    let mut zen = Zen::default();
    let now = Instant::now();
    let top = at(0.0);
    let next = at(1552.0);
    assert_eq!((top.len(), next.len()), (9, 12));
    zen.scroll_pages(top.clone());
    zen.queue_visible(now, |_| PanelLoad::Untracked);
    zen.start_pages(now);
    assert_eq!(top.iter().filter(|v| !zen.waits_to_start(v)).count(), 3);
    zen.scroll_pages(next.clone());
    zen.queue_visible(now, |id| {
        if top[..3].iter().any(|v| v == id) {
            PanelLoad::Loading
        } else {
            PanelLoad::Untracked
        }
    });
    zen.start_pages(now);
    assert!(next.iter().all(|v| zen.waits_to_start(v)));
    let picked = next.last().unwrap();
    zen.typing = crate::host::webview_documents::chat_of(picked).map(str::to_string);
    zen.start_pages(now);
    assert!(zen.waits_to_start(picked));
    zen.there.insert(top[0].clone(), (1, 1));
    zen.start_pages(now);
    assert!(!zen.waits_to_start(picked));
    assert!(zen.waits_to_start(&next[0]));
    zen.there.extend(top.into_iter().map(|v| (v, (1, 1))));
    zen.there.insert(picked.clone(), (1, 1));
    zen.start_pages(now);
    assert_eq!(next.iter().filter(|v| !zen.waits_to_start(v)).count(), 4);
}

#[test]
fn returning_to_a_suspended_view_needs_a_fresh_start() {
    let mut zen = Zen::default();
    let now = Instant::now();
    zen.scroll_pages(at(1552.0));
    zen.there
        .extend(zen.seen.clone().into_iter().map(|v| (v, (1, 1))));
    let warm = zen.seen[7].clone();
    zen.queue_visible(now, |v| {
        if v == warm {
            PanelLoad::Ready
        } else {
            PanelLoad::Untracked
        }
    });
    zen.start_pages(now);
    assert_eq!(zen.there.len(), 1);
    assert!(zen.there.contains_key(&warm));
    assert_eq!(
        zen.seen.iter().filter(|id| !zen.waits_to_start(id)).count(),
        4
    );
}
