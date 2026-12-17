import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PINS_FILE,
  archiveName,
  checkDoggoPin,
  checkReadlinePin,
  compareModules,
  findSidecarBinary,
  parseBuildInfo,
  parseVendorModules,
  readme,
  // eslint-disable-next-line import/no-unresolved
} from "./third-party-sources.mjs";

const pins = JSON.parse(readFileSync(PINS_FILE, "utf8"));

// Shape of `go version -m` on the doggo release binary, shortened.
const BUILD_INFO = [
  "./doggo: go1.26.3",
  "\tpath\tgithub.com/mr-karan/doggo/cmd/doggo",
  "\tmod\tgithub.com/mr-karan/doggo\tv1.1.7\t",
  "\tdep\tgithub.com/miekg/dns\tv1.1.72\th1:vhmr+TF2A3tuoGNkLDFK9zi36F2LS+hKTRW0Uf8kbzI=",
  "\tdep\tgolang.org/x/net\tv0.54.0\th1:2zJIZAxAHV/OHCDTCOHAYehQzLfSXuf/5SoL/Dv6w/w=",
  '\tbuild\t-ldflags="-s -w"',
  "\tbuild\tCGO_ENABLED=0",
  "\tbuild\tvcs.revision=b400c464b445c79805a9987475f862357ce7f49d",
  "",
].join("\n");

const MODULES_TXT = [
  "# github.com/miekg/dns v1.1.72",
  "## explicit; go 1.24.0",
  "github.com/miekg/dns",
  "# golang.org/x/net v0.54.0",
  "## explicit; go 1.25.0",
  "golang.org/x/net/idna",
  "# golang.org/x/sync v0.20.0",
  "golang.org/x/sync/errgroup",
  "",
].join("\n");

describe("build info and vendor/modules.txt", () => {
  it("reads the Go version, module, dependencies and settings", () => {
    const info = parseBuildInfo(BUILD_INFO);
    expect(info.go).toBe("go1.26.3");
    expect(info.mod).toEqual({ path: "github.com/mr-karan/doggo", version: "v1.1.7" });
    expect(info.deps.map((d) => d.path)).toEqual(["github.com/miekg/dns", "golang.org/x/net"]);
    expect(info.settings["vcs.revision"]).toBe("b400c464b445c79805a9987475f862357ce7f49d");
    expect(info.settings.CGO_ENABLED).toBe("0");
  });

  it("takes the replacement of a replaced module", () => {
    const info = parseBuildInfo(
      BUILD_INFO + "\tdep\texample.com/a\tv1.0.0\n\t=>\texample.com/fork\tv1.0.1\th1:y=\n",
    );
    expect(info.deps.at(-1)).toEqual({ path: "example.com/fork", version: "v1.0.1" });
    expect(parseVendorModules("# example.com/a v1.0.0 => example.com/fork v1.0.1\n")).toEqual(
      new Map([["example.com/fork", "v1.0.1"]]),
    );
  });

  it("accepts a vendor tree that holds every linked module at its version", () => {
    expect(compareModules(parseBuildInfo(BUILD_INFO), parseVendorModules(MODULES_TXT))).toEqual([]);
  });

  it("fails when a linked module is missing from vendor/ or differs in version", () => {
    const missing = MODULES_TXT.replace(
      "# golang.org/x/net v0.54.0",
      "# golang.org/x/other v0.1.0",
    );
    expect(compareModules(parseBuildInfo(BUILD_INFO), parseVendorModules(missing))).toEqual([
      "golang.org/x/net v0.54.0 is in the binary but not in vendor/",
    ]);
    const older = MODULES_TXT.replace("dns v1.1.72", "dns v1.1.70");
    expect(compareModules(parseBuildInfo(BUILD_INFO), parseVendorModules(older))).toEqual([
      "github.com/miekg/dns: binary has v1.1.72, vendor/ has v1.1.70",
    ]);
  });

  it("fails on a binary without a module list instead of passing on nothing", () => {
    expect(compareModules(parseBuildInfo("./doggo: go1.26.3\n"), new Map())).toEqual([
      "the binary carries no module list (stripped build info?)",
    ]);
  });
});

describe("sidecar binary", () => {
  it("finds doggo after download-binaries renamed it for Tauri", () => {
    const names = [
      "rozoom-doggo-x86_64-unknown-linux-gnu",
      "rozoom-kubectl-x86_64-unknown-linux-gnu",
    ];
    expect(findSidecarBinary("/bin", "doggo", names)).toBe(
      path.join("/bin", "rozoom-doggo-x86_64-unknown-linux-gnu"),
    );
  });

  it("prefers the file named in the manifest", () => {
    expect(
      findSidecarBinary("/bin", "doggo", ["doggo", "rozoom-doggo-x86_64-unknown-linux-gnu"]),
    ).toBe(path.join("/bin", "doggo"));
  });

  it("finds nothing when doggo is missing instead of taking another tool", () => {
    expect(findSidecarBinary("/bin", "doggo", ["rozoom-dog-x86_64", "rozoom-doggoX"])).toBe("");
    expect(findSidecarBinary("/bin", "doggo", [])).toBe("");
  });
});

describe("pins", () => {
  const info = parseBuildInfo(BUILD_INFO);

  it("accepts the pinned doggo release built from the pinned commit", () => {
    expect(checkDoggoPin(pins.doggo, { version: "v1.1.7", file: "doggo" }, info)).toEqual([]);
  });

  it("fails when doggo is bumped without the source pin", () => {
    const problems = checkDoggoPin(
      pins.doggo,
      { version: "v1.1.8", file: "doggo" },
      parseBuildInfo(BUILD_INFO.replace("v1.1.7", "v1.1.8").replace("b400c464", "0000c464")),
    );
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toMatch(
      /update third-party\/sources.json together with DOGGO_VERSION/,
    );
  });

  it("fails when doggo is not in the install manifest", () => {
    expect(checkDoggoPin(pins.doggo, undefined, info)).toEqual([
      "doggo is not in the install manifest",
    ]);
  });

  it("checks the readline library of aws-dist against the pinned build", () => {
    expect(checkReadlinePin(pins.readline, pins.readline.librarySha256)).toEqual([]);
    expect(checkReadlinePin(pins.readline, "0".repeat(64))[0]).toMatch(
      /update third-party\/sources.json/,
    );
    expect(checkReadlinePin(pins.readline, null)[0]).toMatch(/no longer contains libreadline.so.6/);
  });

  it("pins the doggo version the release workflow downloads", () => {
    const workflow = readFileSync(
      path.join(path.dirname(PINS_FILE), "..", ".github", "workflows", "cicd.yml"),
      "utf8",
    );
    const doggoVersion = workflow.match(/DOGGO_VERSION:\s*"([^"]+)"/)?.[1];
    expect(doggoVersion).toBe(pins.doggo.version);
    expect(pins.doggo.tag).toBe(`v${pins.doggo.version}`);
    const goVersion = workflow.match(/setup-go@v5[\s\S]*?go-version:\s*"([^"]+)"/)?.[1];
    expect(goVersion).toBe(`${pins.doggo.go}.x`);
  });

  it("pins every download by sha256 or commit", () => {
    expect(pins.doggo.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(pins.readline.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pins.readline.librarySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pins.readline.url).toMatch(/^https:\/\//);
    expect(pins.doggo.repository).toMatch(/^https:\/\//);
  });
});

describe("archive", () => {
  it("names the archive after the app version", () => {
    expect(archiveName("0.27.0")).toBe("rozoom-0.27.0-third-party-sources.tar.gz");
  });

  it("describes both components, and only doggo when the build has no AWS CLI", () => {
    const info = parseBuildInfo(BUILD_INFO);
    const full = readme({
      appVersion: "0.27.0",
      doggo: pins.doggo,
      buildInfo: info,
      readline: pins.readline,
    });
    expect(full).toContain("doggo-1.1.7/");
    expect(full).toContain("built upstream with go1.26.3");
    expect(full).toContain("    CGO_ENABLED=0\n");
    expect(full).not.toMatch(/^\s+vcs/m);
    expect(full).toContain("readline/readline-6.2-11.el7.src.rpm");
    const noAws = readme({
      appVersion: "0.27.0",
      doggo: pins.doggo,
      buildInfo: info,
      readline: null,
    });
    expect(noAws).not.toContain("readline");
  });
});
