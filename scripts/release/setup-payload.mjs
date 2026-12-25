import { randomUUID } from "node:crypto";
import { appendFileSync, constants, copyFileSync, createWriteStream, renameSync, rmSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { constants as zstd, createZstdCompress } from "node:zlib";
import { create as tar } from "tar";

// Node's threaded zstd stream can finish before the final job is flushed.
// Keep a single encoder and let pipeline propagate backpressure and errors.
export async function packTarZstd(cwd, entries, level, output, flags = "wx") {
  const compressor = createZstdCompress({
    params: { [zstd.ZSTD_c_compressionLevel]: level },
  });
  const archive = tar({ cwd, portable: true, strict: true }, entries);
  const payload = createWriteStream(output, { flags });
  await pipeline(archive, compressor, payload);
  return payload.bytesWritten;
}

// The footer gives crates/installer/src/payload.rs the length of the
// compressed archive alone, excluding the executable and footer.
export async function packSetup(stub, dist, output) {
  const partial = `${output}.${randomUUID()}.tmp`;
  copyFileSync(stub, partial, constants.COPYFILE_EXCL);
  try {
    // Level 12 is faster but makes the installer about 11% larger.
    const size = await packTarZstd(dist, ["."], 19, partial, "a");
    const footer = Buffer.alloc(16);
    footer.writeBigUInt64LE(BigInt(size));
    footer.write("KMNSETUP", 8);
    appendFileSync(partial, footer);
    renameSync(partial, output);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}
