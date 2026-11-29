//! Source callbacks see only the pending children under their current constraints.

use super::*;
use crate::layout::cx::BoxConstraints;
use crate::layout::fragment::flow::blocks::leaf::Leaf;
use crate::layout::fragment::token::Space;
use crate::style::computed::writing_mode::WritingMode;

enum Node {
    Block(Vec<usize>),
    Leaf(f32),
}

struct Tree {
    nodes: Vec<Node>,
    visits: Vec<(usize, f32)>,
    resolved: Vec<(usize, u32)>,
}

impl Source for Tree {
    type Node = usize;
    type Fragment = f32;

    fn start(
        &mut self,
        node: usize,
        space: &ChildSpace,
        token: Option<TokenId>,
        store: &mut TokenStore,
    ) -> Result<Start<f32>, Error> {
        self.visits.push((node, space.offset));
        match &self.nodes[node] {
            Node::Block(children) => Ok(Start::Block {
                children: children.len() as u32,
            }),
            Node::Leaf(height) => {
                let output = Leaf {
                    content_block: *height,
                    edges: Default::default(),
                }
                .resume(space.fragmentainer, space.offset, token, store)?;
                let fragment = output.fragment.map(|f| f.block_size);
                Ok(Start::Complete(Child {
                    advance: fragment.unwrap_or(0.0),
                    fragment,
                    next: output.next,
                    parallel: false,
                    break_before: false,
                }))
            }
        }
    }

    fn child(
        &mut self,
        parent: usize,
        index: u32,
        space: ChildSpace,
    ) -> Result<(usize, ChildSpace), Error> {
        self.resolved.push((parent, index));
        let Node::Block(children) = &self.nodes[parent] else {
            return Err(Error::InvalidToken);
        };
        Ok((
            *children.get(index as usize).ok_or(Error::InvalidToken)?,
            space,
        ))
    }

    fn finish(
        &mut self,
        _node: usize,
        _space: &ChildSpace,
        output: Output<f32>,
    ) -> Result<Child<f32>, Error> {
        let fragment = output.fragment.map(|f| f.block_size);
        Ok(Child {
            advance: fragment.unwrap_or(0.0),
            fragment,
            next: output.next,
            parallel: false,
            break_before: false,
        })
    }
}

fn space(height: f32) -> ChildSpace {
    ChildSpace::new(
        WritingMode::default(),
        (Some(200.0), None),
        &BoxConstraints::default(),
        Space {
            block_size: Some(height),
            ..Space::pages()
        },
        0.0,
    )
    .unwrap()
}

#[test]
fn resizing_resolves_only_pending_source_children_at_each_depth() {
    let mut tree = Tree {
        nodes: vec![
            Node::Block(vec![1, 2, 5]),
            Node::Leaf(40.0),
            Node::Block(vec![3, 4]),
            Node::Leaf(80.0),
            Node::Leaf(70.0),
            Node::Leaf(10.0),
        ],
        visits: Vec::new(),
        resolved: Vec::new(),
    };
    let mut store = TokenStore::default();
    let first = resume(&mut tree, 0, &space(100.0), None, &mut store).unwrap();
    assert_eq!(first.fragment, Some(100.0));
    assert_eq!(tree.resolved, [(0, 0), (0, 1), (2, 0)]);
    tree.visits.clear();
    tree.resolved.clear();
    let second = resume(&mut tree, 0, &space(60.0), first.next, &mut store).unwrap();
    assert_eq!(second.fragment, Some(60.0));
    assert_eq!(tree.visits, [(0, 0.0), (2, 0.0), (3, 0.0), (4, 20.0)]);
    assert_eq!(tree.resolved, [(0, 1), (2, 0), (2, 1)]);
    tree.visits.clear();
    tree.resolved.clear();
    let last = resume(&mut tree, 0, &space(100.0), second.next, &mut store).unwrap();
    assert_eq!(last.fragment, Some(40.0));
    assert!(last.next.is_none());
    assert_eq!(tree.visits, [(0, 0.0), (2, 0.0), (4, 0.0), (5, 30.0)]);
    assert_eq!(tree.resolved, [(0, 1), (2, 1), (0, 2)]);
}
