#![allow(clippy::disallowed_methods, reason = "build scripts are exempt")]

// Windows builds ship bytecode even in dev. Non-Windows build hosts can
// still cross-compile using the existing embedded source compiler at runtime.
#[cfg(all(windows, debug_assertions))]
#[path = "src/directx_renderer/shader_compilation.rs"]
mod debug_shader;

fn main() {
    println!("cargo:rustc-check-cfg=cfg(gpui_baked_shaders)");
    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        for file in [
            "shaders.hlsl",
            "color_text_raster.hlsl",
            "alpha_correction.hlsl",
        ] {
            println!("cargo:rerun-if-changed=src/{file}");
        }
        println!("cargo:rerun-if-env-changed=GPUI_FXC_PATH");
        shader_compilation::compile_shaders();
        println!("cargo:rustc-cfg=gpui_baked_shaders");
    }
}

#[cfg(windows)]
mod shader_compilation {
    use std::{fs, path::PathBuf};
    #[cfg(not(debug_assertions))]
    use std::{path::Path, process::Command};

    pub fn compile_shaders() {
        let out = PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        #[cfg(not(debug_assertions))]
        let fxc = find_fxc_compiler();
        let mut bindings = String::new();
        let modules = [
            "quad",
            // KaminIDE patch: analytic-gradient quads, a program of their own
            "quad_gradient",
            "shadow",
            "path_rasterization",
            "path_sprite",
            "underline",
            "monochrome_sprite",
            "subpixel_sprite",
            "polychrome_sprite",
            // KaminIDE patch: opaque pages whose ground gives way to the frame
            "keyed_sprite",
            // KaminIDE patch: backdrop blur (тосты)
            "blur",
            // KaminIDE patch: frame clear drawn with blending off (Intel)
            "clear",
            // KaminIDE patch: group composites blended by the output merger
            "group_tiles",
            "emoji_rasterization",
        ];

        for module in modules {
            for stage in ["vertex", "fragment"] {
                let entry = format!("{module}_{stage}");
                let file = out.join(format!("{entry}.dxbc"));
                let vertex = stage == "vertex";
                #[cfg(debug_assertions)]
                {
                    let bytes = super::debug_shader::compile_shader(module, vertex)
                        .unwrap_or_else(|error| panic!("{entry}: {error}"));
                    fs::write(&file, bytes).unwrap();
                }
                #[cfg(not(debug_assertions))]
                {
                    let source = if module == "emoji_rasterization" {
                        "src/color_text_raster.hlsl"
                    } else {
                        "src/shaders.hlsl"
                    };
                    let target = if vertex { "vs_4_1" } else { "ps_4_1" };
                    let result = Command::new(&fxc)
                        .args(["/T", target, "/E", &entry, "/Fo"])
                        .arg(&file)
                        .args(["/O3", source])
                        .output()
                        .expect("Failed to run fxc");
                    assert!(
                        result.status.success(),
                        "{entry}: {}",
                        String::from_utf8_lossy(&result.stderr)
                    );
                }
                bindings.push_str(&format!(
                    "const {}_BYTES: &[u8] = include_bytes!(\"{entry}.dxbc\");\n",
                    entry.to_ascii_uppercase()
                ));
            }
        }
        fs::write(out.join("shaders_bytes.rs"), bindings).unwrap();
    }

    /// Locate `binary` in the newest installed Windows SDK.
    #[cfg(not(debug_assertions))]
    pub fn find_latest_windows_sdk_binary(
        binary: &str,
    ) -> Result<Option<PathBuf>, Box<dyn std::error::Error>> {
        let key = windows_registry::LOCAL_MACHINE
            .open("SOFTWARE\\WOW6432Node\\Microsoft\\Microsoft SDKs\\Windows\\v10.0")?;

        let install_folder: String = key.get_string("InstallationFolder")?; // "C:\Program Files (x86)\Windows Kits\10\"
        let install_folder_bin = Path::new(&install_folder).join("bin");

        let mut versions: Vec<_> = std::fs::read_dir(&install_folder_bin)?
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect();

        versions.sort_by_key(|s| {
            s.split('.')
                .filter_map(|p| p.parse().ok())
                .collect::<Vec<u32>>()
        });

        let arch = match std::env::consts::ARCH {
            "x86_64" => "x64",
            "aarch64" => "arm64",
            _ => Err(format!(
                "Unsupported architecture: {}",
                std::env::consts::ARCH
            ))?,
        };

        Ok(versions
            .into_iter()
            .rev()
            .map(|version| install_folder_bin.join(version).join(arch).join(binary))
            .find(|path| path.is_file()))
    }

    #[cfg(not(debug_assertions))]
    fn find_fxc_compiler() -> PathBuf {
        if let Some(path) = std::env::var_os("GPUI_FXC_PATH").map(PathBuf::from)
            && path.is_file()
        {
            return path;
        }
        if let Some(paths) = std::env::var_os("PATH")
            && let Some(path) = std::env::split_paths(&paths)
                .map(|dir| dir.join("fxc.exe"))
                .find(|path| path.is_file())
        {
            return path;
        }
        find_latest_windows_sdk_binary("fxc.exe")
            .ok()
            .flatten()
            .expect("Failed to find fxc.exe. Set GPUI_FXC_PATH to the SDK compiler.")
    }
}
