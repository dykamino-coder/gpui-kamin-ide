//! Full document passes between frames, with an optional solved-layout recording.

use super::*;
use gpui::{AvailableSpace, ElementPlace, SolvedLayout, point, px, size};
use kamin_html::{BROWSER_CSS, Document};

pub(super) fn run(
    cx: &mut AsyncApp,
    window: WindowHandle<View>,
    fonts: &FontContext,
    args: &Args,
    luid: &work::Adapter,
) -> Result<serde_json::Value> {
    let mut source = Vec::new();
    let html = crate::resources::read_into(&args.path, &mut source)?;
    let mut samples = Vec::with_capacity(args.runs);
    let mut counts = Vec::with_capacity(args.runs);
    let mut records = Vec::with_capacity(args.runs);
    let place = ElementPlace::of_view(window.entity(cx)?.entity_id());
    for _ in 0..args.runs {
        let watch = crate::why::Watch::begin(args, cx, window)?;
        let mut failed_work = None;
        let result = window.update(cx, |view, window, cx| -> Result<_> {
            view.layout_record = None;
            let mut builder = Document::builder(&html, BROWSER_CSS);
            builder.path(&args.path).fonts(fonts)
                .viewport((args.viewport.0 as f32, args.viewport.1 as f32));
            view.doc = builder.build()?;
            view.doc.set_animation_elapsed(view.animation_elapsed);
            view.viewport = Some(args.viewport);
            let opts = view.opts(window);
            let record = (args.mode == Mode::LayoutRecord).then(SolvedLayout::default);
            let work = work::Capture::begin(luid)?;
            let start = Instant::now();
            let mut document_pass = None;
            let phases = if args.mode == Mode::DocumentLayout {
                let (pass, phases) = match view.doc.measure_layout_pass(&opts, &place, window, cx) {
                    Ok(result) => result,
                    Err(error) => {
                        failed_work = Some(work.finish(true, &view.doc));
                        return Err(error.into());
                    }
                };
                document_pass = Some(pass);
                (phases[0], phases[1], phases[2], phases[3])
            } else { window.with_layout_prepaint(
                &place, record.clone(), cx, |window, cx| {
                    let t = Instant::now();
                    let mut root = view.doc.build_layout_bench(&opts);
                    let build = t.elapsed();
                    let t = Instant::now();
                    root.request_layout(window, cx);
                    let request = t.elapsed();
                    let t = Instant::now();
                    root.layout_as_root(size(
                        AvailableSpace::Definite(px(opts.viewport.0)),
                        AvailableSpace::Definite(px(opts.viewport.1)),
                    ), window, cx);
                    let layout = t.elapsed();
                    let t = Instant::now();
                    root.prepaint_at(point(px(0.), px(0.)), window, cx);
                    (build, request, layout, t.elapsed())
                },
            ) };
            // Total also includes deferred prepaint, output detachment and scratch release.
            let total = start.elapsed();
            let work = work.finish(true, &view.doc);
            let (boxes, box_bytes, slot_bytes) = view.doc.layout_bench_storage();
            let [nodes, answers, outputs, tables] = record.as_ref().map(|record| [
                record.nodes(), record.answers(), record.outputs(), record.table_bytes(),
            ]).or_else(|| document_pass.as_ref().map(|pass| pass.record_storage())).unwrap_or_default();
            let storage = json!({"boxes": boxes, "box_record_size_bytes": box_bytes,
                "layout_slot_size_bytes": slot_bytes,
                "document_owner_roots": document_pass.as_ref().map_or(0, |pass| pass.owners().len()),
                "document_text_outputs": document_pass.as_ref().map(|pass| pass.text_output_count()),
                "document_fragments": document_pass.as_ref().map_or(0, |pass| pass.fragments().len()),
                "document_fragment_size_bytes": Document::layout_bench_fragment_size(),
                "solved_node_entry_size_bytes": SolvedLayout::NODE_ENTRY_BYTES,
                "record_nodes": nodes,
                "record_answers": answers,
                "record_outputs": outputs,
                "record_table_bytes": tables});
            view.layout_record = record;
            let sample = report::Sample::from([
                ("build", Some(report::ms(phases.0))),
                ("request_layout", Some(report::ms(phases.1))),
                ("layout", Some(report::ms(phases.2))),
                ("prepaint", Some(report::ms(phases.3))),
                ("total", Some(report::ms(total))),
            ]);
            Ok((sample, work, storage))
        })?;
        if let Some(watch) = watch {
            let error = result.as_ref().err().map(|error| error.to_string());
            watch.end_input(
                cx,
                window,
                json!({
                    "mode": format!("{:?}", args.mode).to_lowercase(),
                    "step": "layout-pass", "error": error,
                    "phases_ms": result.as_ref().ok().map(|result| &result.0),
                    "layout_work": result.as_ref().ok().map(|result| &result.1)
                        .or(failed_work.as_ref()).map(work::Sample::layout_profile),
                    "work_counters": failed_work.as_ref().map(|work| work.json().0),
                }),
            )?;
            if result.is_err() {
                crate::why::finish(args, cx, window)?;
            }
        }
        let (sample, work, storage) = result?;
        samples.push(sample);
        counts.push(work);
        records.push(storage);
    }
    let mut mode = report::mode(&samples);
    report::attach_work(&mut mode, work::json(&counts));
    mode["storage_samples"] = json!(records);
    mode["scope"] = json!(
        "fresh parsed document; complete build/layout/uncropped prepaint; no paint; parse excluded; total includes deferred prepaint, record detachment and temporary arena release"
    );
    #[cfg(feature = "heap-report")]
    crate::holders::attach(cx, window, "layout-pass", &mut mode)?;
    Ok(mode)
}
