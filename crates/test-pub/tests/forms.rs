//! Every form the attribute accepts compiles in the ordinary build, where it
//! keeps the declared visibility and removes the inner field marks; the open
//! build is exercised by the lower crates' facade tests.

mod inner {
    use kamin_test_pub::test_pub;

    #[test_pub]
    /// A function after its documentation.
    pub(crate) fn function() -> u32 {
        1
    }

    #[test_pub]
    #[derive(Default)]
    pub(crate) struct Named {
        #[test_pub]
        /// A marked field keeps its attributes.
        pub(crate) marked: u32,
        pub(crate) plain: u32,
    }

    #[test_pub(fields)]
    #[derive(Default)]
    pub struct OnlyFields {
        #[test_pub]
        pub(super) marked: u32,
    }

    #[test_pub]
    pub(crate) struct Tuple(#[test_pub] pub(crate) u32, pub(crate) u32);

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
fn ordinary_build_keeps_declared_visibility_and_strips_marks() {
    let named = inner::Named::default();
    let tuple = inner::Tuple(3, 4);
    assert_eq!(inner::function() + inner::alias(), 2);
    assert_eq!(named.marked + named.plain, 0);
    assert_eq!(inner::OnlyFields::default().marked, 0);
    assert_eq!(tuple.0 + tuple.1, 7);
    assert_eq!(inner::Methods.method(), 2);
}
