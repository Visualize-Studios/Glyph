import { spawn } from "node:child_process";
import electronPath from "electron";

const env = { ...process.env };
// Ensure Electron does not run in Node-only mode when launched from an Electron-based IDE terminal.
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(String(electronPath), ["."], {
  env,
  stdio: "inherit",
});

child.on("close", (code) => {
  process.exit(code ?? 0);
});
