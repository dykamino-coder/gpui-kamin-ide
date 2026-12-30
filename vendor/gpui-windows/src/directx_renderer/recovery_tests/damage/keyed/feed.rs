//! The keyed shader must consume the margin from this frame, including a
//! partial edge and a protected control. WARP is the mandatory Windows path.
use super::*;

const W: u32 = 192;
const H: u32 = 900;
const PAPER: [u8; 3] = [99, 128, 160];

fn sheet(r: &DirectXRenderer, id: usize, row: impl Fn(u32, u32) -> [u8; 3]) -> gpui::AtlasTile {
    let pixels = (0..W * H)
        .flat_map(|i| {
            let [red, green, blue] = row(i % W, i / W);
            [blue, green, red, 255]
        })
        .collect();
    insert(r, id, W as i32, H as i32, pixels)
}

fn draw(r: &mut DirectXRenderer, key: [f32; 3], offset: u32, depth: u32, id: usize) {
    let ink = if key[0] < 128.0 { 245 } else { 14 };
    let panel = sheet(r, id, |_, _| PAPER);
    let distance =
        |y: u32| (y >= offset && y < H - offset).then(|| (y - offset).min(H - offset - 1 - y));
    let page = sheet(r, id + 1, |x, y| {
        if let Some(d) = distance(y).filter(|&d| d < depth) {
            if x == 0 {
                return [17, 143, 219];
            }
            if x == 1 {
                // The UI covers columns 64..112 on the first half of each edge.
                let level = ((32.5 - (depth - d) as f32) * 255.0 / 32.0).round() as u8;
                return if d < 16 {
                    [level, 4, 7]
                } else {
                    [level, 255, 0]
                };
            }
        }
        if x < 8 { level(key) } else { [ink; 3] }
    });
    let full = scaled(0.0, 0.0, W as f32, H as f32);
    let mut background = sprite(panel, None, 0.0, H as f32);
    let mut feed = sprite(page, Some(key), 0.0, H as f32);
    for s in [&mut background, &mut feed] {
        s.bounds = full;
        s.content_mask.bounds = full;
    }
    feed.pattern.width = gpui::ScaledPixels(-1.0);
    let actual = frame(r, [background, feed]);
    for y in 0..H {
        for x in [0, 1, 12, 63, 64, 82, 111, 112, W - 21, W - 20, W - 1] {
            let alpha = match distance(y) {
                _ if x < 2 => 0.0,
                _ if x >= W - 20 => 1.0,
                Some(d) if d < 16 && (64..112).contains(&x) => 1.0,
                Some(d) if d < depth => {
                    let a = (32.5 - (depth - d) as f32) / 32.0;
                    a * a * (3.0 - 2.0 * a)
                }
                _ => 1.0,
            };
            for (channel, base) in PAPER.into_iter().enumerate() {
                let want = base as f32 * (1.0 - alpha) + ink as f32 * alpha;
                let got = actual[((y * W + x) * 4) as usize + channel];
                assert!(
                    (got as f32 - want).abs() < 2.1,
                    "{x},{y}: {got} vs {want}, depth {depth}"
                );
            }
        }
    }
}

#[test]
fn protected_pixels_survive_full_partial_and_cleared_frames() {
    use crate::GpuAdapterPreference as P;
    for (preference, required) in [(P::Software, true), (P::Default, false)] {
        let result =
            DirectXDevices::with_instrumentation(preference, gpui::Instrumentation::default());
        let device = match result {
            Ok(device) => device,
            Err(e) if !required => {
                eprintln!("default adapter unavailable: {e}");
                continue;
            }
            Err(e) => panic!("WARP is required for feed pixel checks: {e}"),
        };
        eprintln!(
            "feed pixels on {}",
            if required { "WARP" } else { "default" }
        );
        let mut r = offscreen(&device, W, H);
        let mut id = 0;
        for key in KEYS {
            for (offset, depth) in [(48, 32), (79, 11), (79, 0)] {
                draw(&mut r, key, offset, depth, id);
                id += 2;
            }
        }
    }
}
