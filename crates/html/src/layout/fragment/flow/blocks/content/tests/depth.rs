//! The shared source driver resumes deep FC chains on an explicit heap stack.

use super::*;
use crate::layout::fragment::flow::blocks::content::tree::{self, Source, Start};

struct Chain {
    depth: usize,
    leaf_visits: usize,
}

impl Source for Chain {
    type Node = usize;
    type Fragment = f32;

    fn start(
        &mut self,
        node: usize,
        space: &ChildSpace,
        token: Option<TokenId>,
        store: &mut TokenStore,
    ) -> Result<Start<f32>, Error> {
        if node < self.depth {
            return Ok(Start::Block { children: 1 });
        }
        self.leaf_visits += 1;
        let input = ChildInput {
            child: crate::layout::fragment::token::cursor::Child { index: 0, token },
            parallel: false,
        };
        Ok(Start::Complete(leaf(250.0, input, space, store)?))
    }

    fn child(
        &mut self,
        parent: usize,
        index: u32,
        space: ChildSpace,
    ) -> Result<(usize, ChildSpace), Error> {
        assert_eq!(index, 0);
        assert_eq!(space.offset, 0.0);
        Ok((parent + 1, space))
    }

    fn finish(
        &mut self,
        _node: usize,
        _space: &ChildSpace,
        output: Output<f32>,
    ) -> Result<Child<f32>, Error> {
        let fragment = output.fragment.map(|fragment| {
            assert_eq!(fragment.children, [(0, fragment.block_size)]);
            fragment.block_size
        });
        Ok(Child {
            advance: fragment.unwrap_or(0.0),
            fragment,
            next: output.next,
            parallel: false,
            break_before: false,
        })
    }
}

#[test]
fn four_thousand_nested_blocks_resume_on_an_eight_mib_thread_stack() {
    std::thread::Builder::new()
        .stack_size(8 * 1024 * 1024)
        .spawn(|| {
            const DEPTH: usize = 4096;
            let mut source = Chain {
                depth: DEPTH,
                leaf_visits: 0,
            };
            let mut store = TokenStore::default();
            let mut next = None;
            for expected in [100.0, 100.0, 50.0] {
                let output =
                    tree::resume(&mut source, 0, &space(100.0, 0.0), next, &mut store).unwrap();
                assert_eq!(output.fragment, Some(expected));
                next = output.next;
                if let Some(token) = next {
                    assert_eq!(store.subtree(token).len(), DEPTH + 1);
                }
            }
            assert!(next.is_none());
            assert_eq!(source.leaf_visits, 3);
        })
        .unwrap()
        .join()
        .unwrap();
}
