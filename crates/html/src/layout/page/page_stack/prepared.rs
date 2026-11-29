//! Own the FC outputs selected during one page-geometry settlement pass.
use super::{InlinePaint, LeafPaint, PageKid};
use crate::layout::fragment::flow::continuations::{self, Output, Piece, Placed};
use crate::layout::fragment::flow::{blocks::leaf, fragment_leaf_with_space};
use crate::layout::fragment::token::{Error, Space};
use crate::layout::fragment::types::Frag;
use gpui::{AnyElement, App, Window, px, size};

enum Source {
    Leaf(LeafPaint),
    Inline(InlinePaint),
}
enum Fragments {
    Leaf(Vec<Placed<leaf::Fragment>>),
    Inline(Vec<Placed<AnyElement>>),
}
pub(super) struct Prepared {
    sources: Vec<Option<Source>>,
    output: Vec<(usize, Fragments)>,
}
impl Prepared {
    pub(super) fn new(kids: &[PageKid]) -> Self {
        Self {
            sources: kids
                .iter()
                .map(|kid| {
                    kid.leaf
                        .clone()
                        .map(Source::Leaf)
                        .or_else(|| kid.inline.clone().map(Source::Inline))
                })
                .collect(),
            output: Vec::new(),
        }
    }

    pub(super) fn resume(
        &mut self,
        index: usize,
        col: usize,
        offset: f32,
        space_at: &dyn Fn(usize) -> Space,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<Option<Vec<Frag>>, Error> {
        let Some(source) = &self.sources[index] else {
            return Ok(None);
        };
        let (geometry, output) = match source {
            Source::Leaf(leaf) => {
                let parts = fragment_leaf_with_space(
                    &|space| (leaf.geometry)(space),
                    index,
                    col,
                    offset,
                    space_at,
                )?;
                (
                    parts.iter().map(|part| part.geometry).collect(),
                    Fragments::Leaf(parts),
                )
            }
            Source::Inline(build) => {
                let parts = continuations::fragment(
                    index,
                    col,
                    offset,
                    space_at,
                    |space, offset, input, store| {
                        let previous = input
                            .map(|id| store.get(id).cloned().ok_or(Error::InvalidToken))
                            .transpose()?;
                        let from = previous.as_ref().map_or(0.0, |token| token.consumed);
                        let (mut element, cursor) = build(space, offset, previous)?;
                        let laid = element.layout_as_root(
                            size(
                                gpui::AvailableSpace::Definite(px(space
                                    .inline_size
                                    .ok_or(Error::InvalidGeometry)?)),
                                gpui::AvailableSpace::MaxContent,
                            ),
                            window,
                            cx,
                        );
                        let selected = cursor.selected()?;
                        let height = f32::from(laid.height);
                        let mut next = selected.next;
                        if selected.lines > 0
                            && let Some(token) = &mut next
                        {
                            token.consumed += height - selected.block_size;
                        }
                        Ok(Output {
                            fragment: (selected.lines > 0).then_some(Piece {
                                from,
                                block_size: height,
                                content: element,
                            }),
                            next: next.map(|token| store.push(token)).transpose()?,
                        })
                    },
                )?;
                (
                    parts.iter().map(|part| part.geometry).collect(),
                    Fragments::Inline(parts),
                )
            }
        };
        self.output
            .try_reserve(1)
            .map_err(|_| Error::ResourceExhausted)?;
        self.output.push((index, output));
        Ok(Some(geometry))
    }

    pub(super) fn install(self, kids: &mut [PageKid]) -> Result<(), Error> {
        for (index, output) in self.output {
            let kid = &mut kids[index];
            let elements: Vec<_> = match output {
                Fragments::Leaf(parts) => {
                    let Some(Source::Leaf(leaf)) = &self.sources[index] else {
                        return Err(Error::InvalidToken);
                    };
                    parts
                        .into_iter()
                        .map(|part| (leaf.build)(part.space, part.content))
                        .collect()
                }
                Fragments::Inline(parts) => parts.into_iter().map(|part| part.content).collect(),
            };
            let mut elements = elements.into_iter();
            if let Some(main) = elements.next() {
                kid.el = main;
            }
            kid.frags = elements.collect();
        }
        Ok(())
    }
}
