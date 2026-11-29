//! Коробка одной единицы руби (база или аннотация) в контейнере: единица из одного `<rb>`/`<rt>`
//! рисуется его собственной блочной коробкой со своим кеглем и `line-height` (css-ruby-1 §3.3),
//! анонимная — абзацем со стилем уровня; содержимое не рвётся (§3.5.2), без отступа первой
//! строки (§2.1.1); пробельная единица (§2.2 п.6) — один неразрывный пробел, пустая база
//! получает распорку ради общей базовой линии.

use crate::dom::Node;
use crate::dom::whitespace::blank_text;
use crate::layout::box_kind::replaced_tag;
use crate::layout::options::RenderOpts;
use crate::style::computed::{BoxStyle, Display, Position};
use crate::style::values::value::Len;
use crate::text::ruby::{ruby_role, ruby_transform};
use gpui::{AnyElement, IntoElement, ParentElement, div};

// Единица из ОДНОГО `<rb>`/`<rt>` (или элемента с ролью базы /
// аннотации по `display`) рисуется его собственной БЛОЧНОЙ
// коробкой: распорка строки — от его кегля и `line-height` (UA
// `rt { font-size: 50%; line-height: 1 }`), а не от контейнера
// руби. Прежде коробка аннотации носила строку контейнера, и при
// разном кегле контейнера в тесте и эталоне
// (`ruby-base-different-size`: 16px против 32px) аннотации
// вставали на разной высоте; в `nested-ruby-pairing-001` уровень
// `<rt>` (стиль контейнера) выходил выше уровня `<rtc>`. Поля,
// рамка и фон единицы действуют (§3.3: базы и аннотации —
// строчные коробки, все их свойства применяются). Анонимная
// единица (текст) — по-прежнему абзац со стилем уровня.
// Содержимое единицы не рвётся: разрыв внутри базы — только
// вынужденный (§3.5.2), а атом монолитен; без `nowrap` анонимная
// база `あい` рвалась внутри колонки (эталон `rbc-rtc-basic-001`).
// Единица из одних пробелов (межбазовая, межаннотационная,
// межсегментная — css-ruby-1 §2.2 п.6) — это ПРОБЕЛ строки, а не
// пустота: у нас единица — свой блок, и пробел в нём срезался как
// краевой, единица выходила нулевой, а колонка без строки ломала
// общую базовую линию ряда (`ruby-box-generation-*`). Пробел
// заменяется неразрывным: ширина пробела, строка и базовая на месте.
// Пробельной считается и единица, где пробел обёрнут строчным
// элементом: эталоны пишут межбазовый пробел как
// `<rb><span> </span></rb>`, и пустая колонка без строки рядом с
// колонкой «e» роняла базовую ряда (`ruby-box-generation-001-ref`).
// Остаётся ОДИН неразрывный пробел — прочие пробельные тексты
// единицы схлопнулись бы с ним (css-text-3 §4.1.1).
pub(super) fn only_space(nodes: &[Node]) -> bool {
    nodes.iter().all(|n| match n {
        Node::Text(t) => blank_text(t),
        Node::Element(k) => {
            let plain = ruby_role(k)
                .is_some_and(|r| r != crate::style::computed::RubyRole::Container)
                || (k.style.used().reset_box_layout.display.is_none()
                    && k.style.used().reset_context.inline_display != Some(false)
                    && !replaced_tag(k));
            plain && gpui::descend(|| only_space(&k.children))
        }
    })
}

pub(super) fn has_space(nodes: &[Node]) -> bool {
    nodes.iter().any(|n| match n {
        Node::Text(t) => !t.is_empty(),
        Node::Element(k) => gpui::descend(|| has_space(&k.children)),
    })
}

pub(super) fn spaced(nodes: &[Node], done: &mut bool) -> Vec<Node> {
    nodes
        .iter()
        .map(|n| match n {
            Node::Text(t) if !t.is_empty() && !*done => {
                *done = true;
                Node::Text("\u{a0}".into())
            }
            Node::Text(_) => Node::Text(Default::default()),
            Node::Element(k) => {
                let mut k = k.clone();
                k.children = gpui::descend(|| spaced(&k.children, done)).into();
                Node::Element(k)
            }
        })
        .collect()
}

pub(super) fn unit_box(nodes: &[Node], style: &BoxStyle, opts: &RenderOpts) -> AnyElement {
    // CSS Ruby interlinear-block: an empty base container behaves as a
    // single empty base, whose strut still supplies the shared baseline.
    let strut;
    let nodes = if opts.cx.ruby.layers.is_some() && !has_inflow(nodes) {
        strut = empty_base(nodes);
        &strut[..]
    } else {
        nodes
    };
    let blank_space = !nodes.is_empty() && only_space(nodes) && has_space(nodes);
    let owned;
    let nodes = if blank_space {
        owned = spaced(nodes, &mut false);
        &owned[..]
    } else {
        nodes
    };
    let mut style = style.clone();
    style.inh.text_flow.nowrap = Some(true);
    style.tree.ruby_unit = true;
    // CSS Ruby 1 §2.1.1: these units share an inline formatting
    // context, rather than starting indented block paragraphs.
    // Blink line_breaker.cc:846-848 excludes ruby sub-line breakers.
    style.inh.text_flow.text_indent = Some(Len::Px(0.0));
    style.inh.text_flow.text_indent_each_line = Some(false);
    style.inh.text_flow.text_indent_hanging = Some(false);
    if let [Node::Element(k)] = nodes
        && matches!(
            ruby_role(k),
            Some(crate::style::computed::RubyRole::Base)
                | Some(crate::style::computed::RubyRole::Text)
        )
    {
        let mut block = k.clone();
        ruby_transform::clear(block.style.used_mut());
        block.style.used_mut().reset_box_layout.display = Some(Display::Block);
        block.style.used_mut().reset_context.inline_display = None;
        block.style.used_mut().reset_text_box.ruby_role = None;
        block.style.edit_tree(|t| t.ruby_unit = true);
        block.style.used_mut().inh.text_flow.nowrap = Some(true);
        block.style.used_mut().inh.text_flow.text_indent = Some(Len::Px(0.0));
        block.style.used_mut().inh.text_flow.text_indent_each_line = Some(false);
        block.style.used_mut().inh.text_flow.text_indent_hanging = Some(false);
        // База и аннотация выравнивают содержимое своим computed
        // `ruby-align` (css-ruby-1 §4.3), включая унаследованное значение.
        super::stacks::align_units(block.style.used_mut());
        return div()
            .children(
                opts.cx
                    .contracts
                    .build
                    .blocks(&[Node::Element(block)], &style, opts),
            )
            .into_any_element();
    }
    div()
        .children(opts.cx.contracts.build.blocks(nodes, &style, opts))
        .into_any_element()
}

fn has_inflow(nodes: &[Node]) -> bool {
    nodes.iter().any(|node| match node {
        Node::Text(text) => !text.is_empty(),
        Node::Element(e) => {
            !matches!(
                e.style.used().reset_positioned.position,
                Some(Position::Absolute | Position::Fixed)
            ) && (replaced_tag(e) || gpui::descend(|| has_inflow(&e.children)))
        }
    })
}

fn empty_base(nodes: &[Node]) -> Vec<Node> {
    let spacer = Node::Text(crate::text::inline::SPACER.into());
    if let [Node::Element(e)] = nodes
        && ruby_role(e) == Some(crate::style::computed::RubyRole::Base)
    {
        let mut base = e.clone();
        base.children.push(spacer);
        return vec![Node::Element(base)];
    }
    let mut base = nodes.to_vec();
    base.push(spacer);
    base
}
