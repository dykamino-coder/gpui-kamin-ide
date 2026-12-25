// ЕДИНСТВЕННЫЙ сборщик инсталлера: crate kaminide-setup + приклеенный payload
// (tar.zst каталога dist-installer) с футером [len:u64 LE]["KMNSETUP"].
// NSIS удалён из репозитория: его стаб мигал консолями и ловился эвристиками
// антивирусов как дроппер (Kaspersky на 1.0.47).
//
// Порядок:
//   1. build_installer.mjs — собирает раскладку dist-installer/
//      (шелл+CEF+runtime+builtin-extensions).
//   2. Использовать стаб из сборки workspace или собрать его отдельно.
//   3. Копия стаба → dist-installer/kaminide-setup.exe (нужен для /uninstall).
//   4. tar.zst(dist-installer) приклеить к свежей копии стаба + футер.
// Выход: KaminIDE_<version>_x64-setup.exe в корне.

import { execFileSync } from "node:child_process"
import { readFileSync, statSync, copyFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { packSetup } from "./release/setup-payload.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const version = /version\s*=\s*"([^"]+)"/.exec(readFileSync(join(root, "Cargo.toml"), "utf8"))[1]
const dist = join(root, "dist-installer")
const stub = join(root, "target", "release", "kaminide-setup.exe")
const out = join(root, `KaminIDE_${version}_x64-setup.exe`)

// 1. Собрать dist-installer/ (проверенная сборка из build_installer.mjs).
console.log("[setup] assembling dist-installer/ …")
execFileSync("node", [join(root, "scripts", "build_installer.mjs")], { stdio: "inherit" })

// CI уже собрал стаб вместе с остальным workspace в этом задании.
if (process.env.KAMIN_SETUP_STUB !== "1") {
  console.log("[setup] building kaminide-setup crate …")
  execFileSync("cargo", ["build", "--release", "--offline", "-p", "kaminide-setup"], {
    stdio: "inherit",
    cwd: root,
  })
}
// Guard: стаб не старше Cargo.toml (та же логика, что у NSIS-гварда).
if (statSync(stub).mtimeMs < statSync(join(root, "Cargo.toml")).mtimeMs) {
  console.error("[setup] kaminide-setup.exe СТАРШЕ Cargo.toml — cargo build не пересобрал")
  process.exit(1)
}

// 3. Копия стаба в dist для /uninstall (без payload — распакованный exe в
//    каталоге установки только удаляет).
copyFileSync(stub, join(dist, "kaminide-setup.exe"))

// 4. tar.zst каталога dist-installer.
console.log("[setup] tar+zstd dist-installer/ …")
await packSetup(stub, dist, out)
console.log(`[setup] готово: ${out} (${(statSync(out).size / 1e6).toFixed(1)}MB)`)
