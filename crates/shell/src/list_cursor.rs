//! Общие границы и перемещение активной строки поисковых списков.

pub(crate) struct ListCursor;

impl ListCursor {
    pub(crate) fn index(active: usize, len: usize) -> usize {
        active.min(len.saturating_sub(1))
    }

    pub(crate) fn move_by(active: &mut usize, len: usize, delta: i32) {
        *active = active
            .saturating_add_signed(delta as isize)
            .min(len.saturating_sub(1));
    }
}

#[cfg(test)]
mod tests {
    use super::ListCursor;

    #[test]
    fn empty_and_shortened_lists_clamp_the_cursor() {
        assert_eq!(ListCursor::index(7, 0), 0);
        assert_eq!(ListCursor::index(7, 3), 2);
        assert_eq!(ListCursor::index(1, 3), 1);
    }

    #[test]
    fn arrows_stop_at_both_ends_and_reset_an_empty_list() {
        let mut active = 0;
        ListCursor::move_by(&mut active, 3, -1);
        assert_eq!(active, 0);
        ListCursor::move_by(&mut active, 3, 1);
        assert_eq!(active, 1);
        ListCursor::move_by(&mut active, 3, 9);
        assert_eq!(active, 2);
        ListCursor::move_by(&mut active, 0, -1);
        assert_eq!(active, 0);
    }
}
