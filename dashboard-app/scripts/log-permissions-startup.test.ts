import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const appDir = path.resolve(__dirname, "..");
const read = (file: string) => readFileSync(path.join(appDir, file), "utf8");

// The log plugin creates the log directory and logs.log with the umask, and the app closes
// them to other users during startup. PR CI does not compile the Rust side, and the Rust unit
// test of harden_dir cannot see whether startup still makes the call. The release smoke
// (deb-render-smoke.sh) reads the real modes after a launch; this shows the same on every PR.
describe("log permissions at startup", () => {
  it("closes the log directory in setup, after the log plugin has created it", () => {
    const setup =
      /\.setup\(move \|app\| \{([\s\S]*?)\n {8}\}\)/.exec(read("src-tauri/src/main.rs"))?.[1] ?? "";
    expect(setup).toContain("private_files::harden_log_dir(app.handle());");
  });

  it("takes the directory from Tauri: on macOS it is not under the app data root", () => {
    const hardenLogDir =
      /pub fn harden_log_dir[\s\S]*?\n\}\n/.exec(read("src-tauri/src/private_files.rs"))?.[0] ?? "";
    expect(hardenLogDir).toContain(".app_log_dir()");
    expect(hardenLogDir).toContain("harden_dir(&dir, &mut report);");
  });
});
