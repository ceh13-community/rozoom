import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const conf = JSON.parse(readFileSync(resolve("src-tauri/tauri.conf.json"), "utf8")) as {
  bundle: {
    shortDescription?: string;
    license?: string;
    linux?: { deb?: { desktopTemplate?: string }; rpm?: { desktopTemplate?: string } };
  };
};
const cargo = readFileSync(resolve("src-tauri/Cargo.toml"), "utf8");
const template = readFileSync(resolve("src-tauri/desktop-template.desktop"), "utf8");
const fallbackRpm = readFileSync(resolve("scripts/build-linux-rpm.sh"), "utf8");

describe("Linux package metadata", () => {
  it("gives the .rpm the same menu entry as the .deb", () => {
    expect(conf.bundle.linux?.deb?.desktopTemplate).toBe("desktop-template.desktop");
    expect(conf.bundle.linux?.rpm?.desktopTemplate).toBe("desktop-template.desktop");
    expect(template).toContain("Name=ROZOOM - K8s Linter IDE");
    expect(template).toMatch(/^Categories=\S+/m);
  });

  it("states the description and the license of the repository", () => {
    const license = readFileSync(resolve("../LICENSE"), "utf8");
    expect(license).toContain("Apache License");
    expect(conf.bundle.license).toBe("Apache-2.0");
    expect(conf.bundle.shortDescription).toBe("Desktop Kubernetes fleet IDE");
    expect(cargo).not.toContain("A Tauri App");
    expect(fallbackRpm).toContain("License: Apache-2.0");
  });
});
