//! Every form the attribute accepts compiles in the ordinary build, where it
//! keeps the declared visibility; the open build is exercised by the lower
//! crates' facade tests.

mod inner {
    use kamin_test_pub::test_pub;

    #[test_pub]
    /// A function after its documentation.
    pub(crate) fn function() -> u32 {
        1
    }

    #[test_pub(item, fields(marked))]
    #[derive(Default)]
    pub(crate) struct Named {
        /// A listed field keeps its attributes.
        pub(crate) marked: u32,
        pub(crate) plain: std::collections::HashMap<u32, u32>,
    }

    #[derive(Default)]
    #[test_pub(fields(marked, r#type))]
    pub struct OnlyFields {
        pub(super) marked: u32,
        pub(super) r#type: u32,
    }

    pub(crate) struct Methods;

    impl Methods {
        #[test_pub]
        pub(crate) fn method(&self) -> u32 {
            2
        }
    }

    #[test_pub]
    pub(crate) use self::function as alias;
}

#[test]
fn ordinary_build_keeps_declared_visibility() {
    let named = inner::Named::default();
    let only = inner::OnlyFields::default();
    assert_eq!(inner::function() + inner::alias(), 2);
    assert_eq!(named.marked + named.plain.len() as u32, 0);
    assert_eq!(only.marked + only.r#type, 0);
    assert_eq!(inner::Methods.method(), 2);
}
