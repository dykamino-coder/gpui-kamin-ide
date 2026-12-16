import "./setup.mjs";
import { spawn } from "node:child_process";

// Node's --test coordinator does not execute --import itself. Own the sentinel
// here so every test file inherits one live guardian for the whole process tree.
const setup = new URL("./setup.mjs", import.meta.url).href;
const child = spawn(
  process.execPath,
  ["--import", setup, ...process.argv.slice(2)],
  {
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
  },
);
child.once("error", (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
