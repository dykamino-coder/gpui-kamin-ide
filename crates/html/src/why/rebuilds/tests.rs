//! The protocol and text forms of the ledger, by draw.

use kamin_style::journal::{self, Work};

#[test]
fn the_ledger_and_geometry_have_their_protocol_form_by_draw() {
    let (_one, _reader) = crate::why::test_reader();
    journal::take_rebuilds();
    let geometry = journal::request_geometry();
    {
        let _hover = journal::source("state:hover");
        journal::rebuild(Work::Paint, 12, 1, "inh.text_ink", || "<a>".into());
    }
    journal::layout_call(1);
    journal::geometry(|| journal::Row {
        node: 4,
        kind: "sticky",
        phase: "prepaint",
        bounds: [0., 10., 100., 20.],
        shift: Some([0., 30.]),
        reason: "applied",
        ..Default::default()
    });
    let mut phases = [std::time::Duration::ZERO; 6];
    phases[2] = std::time::Duration::from_micros(1500);
    journal::window_frame(false, Some((std::time::Instant::now(), phases)));
    let mut f = serde_json::json!({});
    f["rebuilds"] = super::to_json(&journal::take_rebuilds());
    f["geometry"] = super::geometry_json(&journal::take_geometry());
    drop(geometry);
    let r = &f["rebuilds"];
    let draw = &r["draws"][0]["draw"];
    assert_eq!(r["nodes"]["paint"], 1);
    assert_eq!(r["draws"][0]["built"], false);
    assert_eq!(r["top"]["reason"], "inh.text_ink");
    assert_eq!(r["cause"], r["top"]);
    assert_eq!(r["draws"][0]["phases_ms"]["layout_as_root"], 1.5);
    assert_eq!(r["draws"][0]["phases_ms"]["paint"], 0.);
    assert_eq!(r["entries"][0]["source"], "state:hover");
    assert_eq!(&r["entries"][0]["draw"], draw);
    assert_eq!(&r["layout_calls"][0]["draw"], draw);
    assert_eq!(&f["geometry"]["rows"][0]["draw"], draw);
    let site = r["entries"][0]["site"].as_str().unwrap();
    assert!(site.contains("why/rebuilds/tests.rs:"), "{site}");
    assert_eq!(r["layout_calls"][0]["initiator"], "draw");
    assert_eq!(
        f["geometry"]["rows"][0]["shift"],
        serde_json::json!([0., 30.])
    );
    let mut text = String::new();
    super::render(&mut text, &f);
    let head = format!(
        "draw {draw} replayed: nodes style=0 layout=0 build=0 paint=1; \
         top paint state:hover inh.text_ink (1 nodes); request_layout x1"
    );
    assert!(text.contains(&head), "{text}");
    assert!(
        text.contains("    phases ms build=0.000 request_layout=0.000 layout_as_root=1.500 "),
        "{text}"
    );
    assert!(
        text.contains("    rebuild paint node 12 x1 state:hover"),
        "{text}"
    );
    assert!(text.contains("    request_layout #1 at "), "{text}");
    assert!(
        text.contains("    geometry sticky node 4 prepaint"),
        "{text}"
    );
}
