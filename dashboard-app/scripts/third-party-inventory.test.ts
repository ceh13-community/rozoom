import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkAwsLibraries,
  checkAzPackages,
  classifyLicense,
  classifyPackage,
  licenseTextTitle,
  parseMetadata,
  scanPythonPackages,
  // eslint-disable-next-line import/no-unresolved
} from "./third-party-inventory.mjs";
// eslint-disable-next-line import/no-unresolved
import { PINS_FILE } from "./third-party-sources.mjs";

const pins = JSON.parse(readFileSync(PINS_FILE, "utf8"));

describe("license classification", () => {
  it("tells LGPL from GPL in metadata and classifiers", () => {
    expect(
      classifyLicense([
        "License :: OSI Approved :: GNU Library or Lesser General Public License (LGPL)",
      ]),
    ).toBe("lgpl");
    expect(classifyLicense(["LGPL-2.1"])).toBe("lgpl");
    expect(classifyLicense(["LGPLv3"])).toBe("lgpl");
    expect(
      classifyLicense([
        "License :: OSI Approved :: GNU General Public License v2 or later (GPLv2+)",
      ]),
    ).toBe("gpl");
    expect(classifyLicense(["GPL-3.0-or-later"])).toBe("gpl");
    expect(classifyLicense(["MIT", "GPL-2.0-only"])).toBe("gpl");
  });

  it("recognizes permissive licenses and leaves the rest unknown", () => {
    expect(classifyLicense(["MIT"])).toBe("permissive");
    expect(
      classifyLicense(["Apache-2.0", "License :: OSI Approved :: Apache Software License"]),
    ).toBe("permissive");
    expect(classifyLicense(["UNKNOWN", "License :: OSI Approved"])).toBe("unknown");
    expect(classifyLicense([])).toBe("unknown");
  });

  it("reads the title of a license text", () => {
    expect(
      licenseTextTitle("                   GNU LESSER GENERAL PUBLIC LICENSE\n Version 3"),
    ).toBe("LGPL-3.0");
    expect(licenseTextTitle("GNU LESSER GENERAL PUBLIC LICENSE\n Version 2.1, February 1999")).toBe(
      "LGPL",
    );
    expect(licenseTextTitle("                    GNU GENERAL PUBLIC LICENSE\n Version 3")).toBe(
      "GPL-3.0",
    );
    expect(licenseTextTitle("GNU GENERAL PUBLIC LICENSE\n Version 2, June 1991")).toBe("GPL");
    expect(
      licenseTextTitle("Copyright (c) 2020 X\n\nPermission is hereby granted, free of charge, to"),
    ).toBe("MIT");
    expect(licenseTextTitle("just some words")).toBe("");
  });

  it("never lets a license file turn proprietary metadata permissive", () => {
    const proprietary = ["License :: Other/Proprietary License"];
    expect(classifyPackage({ statements: proprietary, titles: ["Apache", "MIT"] })).toBe("unknown");
    expect(classifyPackage({ statements: ["Proprietary"], titles: [] })).toBe("unknown");
    expect(classifyPackage({ statements: ["Commercial"], titles: ["BSD"] })).toBe("unknown");
    expect(classifyPackage({ statements: proprietary, titles: ["GPL-3.0"] })).toBe("gpl");
  });

  it("lets license files name the license only when the metadata is silent", () => {
    expect(classifyPackage({ statements: ["UNKNOWN"], titles: ["MIT"] })).toBe("permissive");
    expect(classifyPackage({ statements: ["MIT"], titles: ["GPL"] })).toBe("gpl");
    expect(classifyPackage({ statements: ["MIT"], titles: ["LGPL"] })).toBe("lgpl");
    expect(classifyPackage({ statements: ["UNKNOWN"], titles: [""] })).toBe("unknown");
  });

  it("parses metadata without picking up the long License body", () => {
    const meta = parseMetadata(
      "Metadata-Version: 2.1\nName: scp\nVersion: 0.13.2\nLicense: LGPL\n        line two of a long field\n" +
        "Classifier: Programming Language :: Python\nClassifier: License :: OSI Approved :: GNU Library or Lesser General Public License (LGPL)\n" +
        "License-File: LICENSE\n\nLong description mentioning the GNU General Public License\n",
    );
    expect(meta).toMatchObject({ name: "scp", version: "0.13.2", license: "LGPL" });
    expect(meta.classifiers).toHaveLength(1);
    expect(meta.licenseFiles).toEqual(["LICENSE"]);
  });
});

describe("az-dist", () => {
  const listed = (name: string, version: string) => ({ name, version, statements: ["LGPL"] });

  it("accepts the listed LGPL packages and permissive ones", () => {
    const az = pins.embedded.filter((c: { in: string }) => c.in === "az");
    const packages = [
      ...az.map((c: { name: string; version: string }) => listed(c.name, c.version)),
      { name: "requests", version: "2.33.0", statements: ["Apache-2.0"] },
    ];
    expect(checkAzPackages(packages, pins)).toEqual([]);
  });

  it("fails on a GPL package, an unlisted LGPL package and an unknown license", () => {
    const az = pins.embedded
      .filter((c: { in: string }) => c.in === "az")
      .map((c: { name: string; version: string }) => listed(c.name, c.version));
    const problems = checkAzPackages(
      [
        ...az,
        { name: "gpl-thing", version: "1.0", statements: ["GPL-3.0-only"] },
        { name: "new-lgpl", version: "2.0", statements: ["LGPL-3.0-or-later"] },
        { name: "mystery", version: "0.1", statements: ["UNKNOWN"] },
      ],
      pins,
    );
    expect(problems).toEqual([
      "az-dist: gpl-thing 1.0 is GPL; it cannot ship without its source",
      'az-dist: new-lgpl 2.0 is LGPL and not listed in "embedded"',
      "az-dist: mystery 0.1: no recognizable license; review it and record it in azReviewed",
    ]);
  });

  it("fails when a listed LGPL package changed version or is gone", () => {
    const problems = checkAzPackages(
      [listed("paramiko", "9.9.9"), { name: "requests", version: "1", statements: ["MIT"] }],
      pins,
    );
    expect(problems).toContain('az-dist: paramiko is 9.9.9, "embedded" lists 5.0.0');
    expect(problems).toContain('"embedded" lists scp for az-dist, but az-dist no longer has it');
  });

  it("takes a reviewed license over the metadata", () => {
    const reviewedPins = { ...pins, azReviewed: { mystery: "MIT (license file in the sdist)" } };
    const problems = checkAzPackages(
      [
        ...pins.embedded
          .filter((c: { in: string }) => c.in === "az")
          .map((c: { name: string; version: string }) => listed(c.name, c.version)),
        { name: "Mystery", version: "0.1", statements: ["UNKNOWN"] },
      ],
      reviewedPins,
    );
    expect(problems).toEqual([]);
  });

  it("fails on an empty scan instead of passing on nothing", () => {
    expect(checkAzPackages([], { ...pins, embedded: [] })).toEqual([
      "az-dist: no Python package metadata found (wrong directory?)",
    ]);
  });

  describe("on disk", () => {
    let root = "";
    afterEach(() => {
      if (root) rmSync(root, { recursive: true, force: true });
    });

    it("does not call an LGPL-3.0 package GPL for the GPL text it must ship", () => {
      root = mkdtempSync(path.join(os.tmpdir(), "inv-"));
      const info = path.join(root, "lib", "site-packages", "PyGithub-1.55.dist-info");
      mkdirSync(info, { recursive: true });
      writeFileSync(
        path.join(info, "METADATA"),
        "Name: PyGithub\nVersion: 1.55\nLicense: UNKNOWN\nClassifier: License :: OSI Approved :: GNU Library or Lesser General Public License (LGPL)\n\n",
      );
      writeFileSync(
        path.join(info, "COPYING"),
        "                    GNU GENERAL PUBLIC LICENSE\n Version 3, 29 June 2007\n",
      );
      writeFileSync(
        path.join(info, "COPYING.LESSER"),
        "                   GNU LESSER GENERAL PUBLIC LICENSE\n Version 3, 29 June 2007\n",
      );
      const [pkg] = scanPythonPackages(root);
      expect(pkg).toMatchObject({ name: "PyGithub", version: "1.55" });
      expect(classifyPackage(pkg)).toBe("lgpl");
    });

    it("keeps a GPL text next to an LGPL-2.1 one GPL", () => {
      root = mkdtempSync(path.join(os.tmpdir(), "inv-"));
      const info = path.join(root, "mixed-1.0.dist-info");
      mkdirSync(info, { recursive: true });
      writeFileSync(path.join(info, "METADATA"), "Name: mixed\nVersion: 1.0\nLicense: LGPL\n\n");
      writeFileSync(
        path.join(info, "COPYING"),
        "GNU GENERAL PUBLIC LICENSE\n Version 3, 29 June 2007\n",
      );
      writeFileSync(
        path.join(info, "COPYING.LIB"),
        "GNU LESSER GENERAL PUBLIC LICENSE\n Version 2.1, February 1999\n",
      );
      const [pkg] = scanPythonPackages(root);
      expect(classifyPackage(pkg)).toBe("gpl");
    });

    it("reports a proprietary package with an Apache NOTICE as unknown", () => {
      root = mkdtempSync(path.join(os.tmpdir(), "inv-"));
      const info = path.join(root, "closed-2.0.dist-info");
      mkdirSync(info, { recursive: true });
      writeFileSync(
        path.join(info, "METADATA"),
        "Name: closed\nVersion: 2.0\nLicense: Proprietary\nClassifier: License :: Other/Proprietary License\n\n",
      );
      writeFileSync(
        path.join(info, "NOTICE"),
        "This product includes software under the Apache License, Version 2.0.\n",
      );
      writeFileSync(
        path.join(info, "LICENSE"),
        "Copyright (c) Vendor. Parts: Permission is hereby granted, free of charge, to\n",
      );
      const [pkg] = scanPythonPackages(root);
      expect(classifyPackage(pkg)).toBe("unknown");
      expect(checkAzPackages([pkg], { ...pins, embedded: [] })).toEqual([
        "az-dist: closed 2.0: no recognizable license; review it and record it in azReviewed",
      ]);
    });

    it("reads the license files named by License-File and skips NOTICE", () => {
      root = mkdtempSync(path.join(os.tmpdir(), "inv-"));
      const info = path.join(root, "pep639-1.0.dist-info");
      mkdirSync(path.join(info, "licenses", "third"), { recursive: true });
      writeFileSync(
        path.join(info, "METADATA"),
        "Name: pep639\nVersion: 1.0\nLicense-File: third/GPL-2.0.txt\nLicense-File: ../../outside\n\n",
      );
      writeFileSync(
        path.join(info, "licenses", "third", "GPL-2.0.txt"),
        "GNU GENERAL PUBLIC LICENSE\n Version 2, June 1991\n",
      );
      writeFileSync(path.join(info, "NOTICE"), "GNU GENERAL PUBLIC LICENSE\n");
      const [pkg] = scanPythonPackages(root);
      expect(pkg.titles).toEqual(["GPL"]);
      expect(classifyPackage(pkg)).toBe("gpl");
    });

    it("finds a GPL package by its license file when the metadata is silent", () => {
      root = mkdtempSync(path.join(os.tmpdir(), "inv-"));
      const info = path.join(root, "silent-1.0.dist-info");
      mkdirSync(path.join(info, "licenses"), { recursive: true });
      writeFileSync(
        path.join(info, "METADATA"),
        "Name: silent\nVersion: 1.0\nLicense: UNKNOWN\n\n",
      );
      writeFileSync(
        path.join(info, "licenses", "LICENSE"),
        "GNU GENERAL PUBLIC LICENSE\nVersion 3\n",
      );
      const [pkg] = scanPythonPackages(root);
      expect(classifyPackage(pkg)).toBe("gpl");
    });
  });
});

describe("aws-dist", () => {
  const known = [
    "libbz2.so.1.0",
    "libffi.so.8",
    "liblzma.so.5",
    "libpython3.14.so.1.0",
    "libreadline.so.6",
    "libsqlite3.so",
    "libtinfo.so.5",
    "libuuid.so.1",
    "libz.so.1",
    "_awscrt.abi3.so",
    "_ruamel_yaml.cpython-314-x86_64-linux-gnu.so",
  ].map((name) => ({ relative: name, name }));
  const stdlib = {
    relative: "python3.14/lib-dynload/_ssl.cpython-314-x86_64-linux-gnu.so",
    name: "_ssl.cpython-314-x86_64-linux-gnu.so",
  };

  it("accepts the audited libraries, a newer Python and the standard library modules", () => {
    expect(checkAwsLibraries([...known, stdlib], pins)).toEqual([]);
    const newer = known.map((l) =>
      l.name.startsWith("libpython")
        ? { relative: "libpython3.15.so.1.0", name: "libpython3.15.so.1.0" }
        : l,
    );
    expect(checkAwsLibraries(newer, pins)).toEqual([]);
  });

  it("fails on an unknown native library or extension module", () => {
    const problems = checkAwsLibraries(
      [
        ...known,
        { relative: "libgmp.so.10", name: "libgmp.so.10" },
        { relative: "_newthing.abi3.so", name: "_newthing.abi3.so" },
      ],
      pins,
    );
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/libgmp.so.10: unknown native library/);
    expect(problems[1]).toMatch(/_newthing.abi3.so: unknown Python extension module/);
  });

  it("fails on a known GPL library whose source is not listed", () => {
    const withoutSource = {
      ...pins,
      embedded: pins.embedded.filter((c: { in: string }) => c.in !== "aws"),
    };
    expect(checkAwsLibraries(known, withoutSource)).toEqual([
      'aws-dist/libreadline.so.6 is GPL-3.0-or-later but has no entry with its source in "embedded"',
    ]);
  });

  it("fails on an empty scan instead of passing on nothing", () => {
    expect(checkAwsLibraries([], pins)).toEqual([
      "aws-dist: no shared libraries found (wrong directory?)",
    ]);
  });
});
