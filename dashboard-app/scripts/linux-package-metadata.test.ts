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
const slim = JSON.parse(readFileSync(resolve("src-tauri/tauri.slim.conf.json"), "utf8")) as {
  bundle: { license?: string };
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

  it("states the description", () => {
    expect(conf.bundle.shortDescription).toBe("Desktop Kubernetes fleet IDE");
    expect(cargo).not.toContain("A Tauri App");
  });

  it("names ROZOOM and the licenses of the bundled tools in the full build, Apache-2.0 in the slim build", () => {
    const license = readFileSync(resolve("../LICENSE"), "utf8");
    expect(license).toContain("Apache License");
    const tools = (
      JSON.parse(readFileSync(resolve("../third-party/tools.json"), "utf8")) as {
        tools: Record<string, { license: string; variants: string[] }>;
      }
    ).tools;
    // Only ROZOOM itself and the bundled tools from third-party/tools.json; the Rust crates and npm
    // packages inside the app binary are listed in THIRD-PARTY-LICENSES.md, not in this field.
    const ids = (variant: string) =>
      new Set([
        "Apache-2.0",
        ...Object.values(tools)
          .filter((tool) => tool.variants.includes(variant))
          .flatMap((tool) => tool.license.split(" AND ")),
      ]);

    expect(new Set(conf.bundle.license?.split(" AND "))).toEqual(ids("full"));
    expect(conf.bundle.license?.startsWith("Apache-2.0 AND ")).toBe(true);
    expect(conf.bundle.license).toContain("GPL-3.0-only");
    expect(ids("slim")).toEqual(new Set(["Apache-2.0"]));
    expect(slim.bundle.license).toBe("Apache-2.0");
    expect(fallbackRpm).toContain("License: ${PACKAGE_LICENSE}");
    expect(fallbackRpm).toContain('PACKAGE_LICENSE="Apache-2.0"');
  });
});
