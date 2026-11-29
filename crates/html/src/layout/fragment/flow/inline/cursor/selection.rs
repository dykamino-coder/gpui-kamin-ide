//! A native paragraph keeps only the lines selected for its current fragment.
use super::*;
use crate::layout::fragment::flow::inline::Inline;
use crate::layout::fragment::token::{Error, Space, TokenStore};

#[derive(Debug)]
pub(super) struct Request {
    space: Space,
    offset: f32,
    input: Option<Token>,
}

#[derive(Clone, Debug)]
pub(crate) struct Selected {
    pub(crate) lines: usize,
    pub(crate) block_size: f32,
    pub(crate) next: Option<Token>,
}

impl Cursor {
    pub(crate) fn for_fragment(
        space: Space,
        offset: f32,
        input: Option<Token>,
    ) -> Result<Self, Error> {
        if input.as_ref().is_some_and(
            |token| !matches!(&token.fc, FcState::Inline(state) if state.child.is_none()),
        ) {
            return Err(Error::InvalidToken);
        }
        let mut local = input.clone();
        // The source address survives; consumed space belongs to preceding fragments.
        if let Some(token) = &mut local {
            token.consumed = 0.0;
        }
        Ok(Self {
            token: RefCell::new(local),
            fragment: Some(Request {
                space,
                offset,
                input,
            }),
            selected: RefCell::default(),
        })
    }

    pub(crate) fn is_fragment(&self) -> bool {
        self.fragment.is_some()
    }

    pub(crate) fn select(&self, paragraph: &Inline) -> Option<usize> {
        let request = self.fragment.as_ref()?;
        let result = (|| {
            let mut store = TokenStore::default();
            let input = request
                .input
                .clone()
                .map(|token| store.push(token))
                .transpose()?;
            let candidate =
                paragraph.resume(request.space, request.offset, input, &mut store, false)?;
            Ok(Selected {
                lines: candidate.lines.len(),
                block_size: candidate.end - paragraph.lines.first().map_or(0.0, |line| line.top),
                next: candidate
                    .next
                    .map(|id| store.get(id).cloned().ok_or(Error::InvalidToken))
                    .transpose()?,
            })
        })();
        let count = result.as_ref().map_or(0, |selected| selected.lines);
        *self.selected.borrow_mut() = Some(result);
        Some(count)
    }

    pub(crate) fn selected(&self) -> Result<Selected, Error> {
        self.selected
            .borrow()
            .clone()
            .ok_or(Error::InvalidGeometry)?
    }
}
