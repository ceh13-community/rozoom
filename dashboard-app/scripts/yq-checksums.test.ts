import { describe, expect, it } from "vitest";
import { parseYqSha256 } from "./yq-checksums.mjs";

// Shortened copy of the yq v4.55.1 release files: same layout, fewer algorithms.
// SHA3-256 sits right after SHA-256, so picking the wrong column shows up.
const ORDER = ["CRC32", "MD5", "SHA1", "SHA-224", "SHA-256", "SHA3-256", "SHA-512"].join("\n");

const SHA256_LINUX = "6e92be74575f4a03255b0aff9f7fcba37071a26c955387d4f62ca21ed4e190e9";
const SHA3_LINUX = "a52bedc4e8bb373cff3fed0217c82ac6b38d35fc02e3af5c43795de7a8b0dbbe";
const SHA256_TGZ = "9712220c831772cd6f82598900dafb30542ba525d0345d8b0b7eda5fe7bd12ee";

const row = (name: string, sha256: string, sha3: string) =>
  [
    name,
    "9b46bc91",
    "e9a86f337f819123d062b06c623e1390",
    "a".repeat(40),
    "b".repeat(56),
    sha256,
    sha3,
    "c".repeat(128),
  ].join(" ");

const CHECKSUMS = [
  row("yq_linux_amd64.tar.gz", SHA256_TGZ, "d".repeat(64)),
  row("yq_linux_amd64", SHA256_LINUX, SHA3_LINUX),
  row("yq_windows_amd64.exe", "e".repeat(64), "f".repeat(64)),
].join("\n");

describe("parseYqSha256", () => {
  it("takes the SHA-256 column named in checksums_hashes_order", () => {
    expect(parseYqSha256(ORDER, CHECKSUMS, "yq_linux_amd64")).toBe(SHA256_LINUX);
  });

  it("matches the whole file name, not a prefix of a longer one", () => {
    expect(parseYqSha256(ORDER, CHECKSUMS, "yq_linux_amd64.tar.gz")).toBe(SHA256_TGZ);
  });

  it("accepts CRLF line endings and blank lines", () => {
    const crlf = `\r\n${CHECKSUMS.replace(/\n/g, "\r\n")}\r\n`;
    expect(parseYqSha256(ORDER.replace(/\n/g, "\r\n"), crlf, "yq_linux_amd64")).toBe(SHA256_LINUX);
  });

  it("fails when the asset has no line", () => {
    expect(() => parseYqSha256(ORDER, CHECKSUMS, "yq_darwin_arm64")).toThrow(
      /no line for yq_darwin_arm64/,
    );
  });

  it("fails when the order lists no SHA-256", () => {
    expect(() =>
      parseYqSha256(ORDER.replace("SHA-256\n", ""), CHECKSUMS, "yq_linux_amd64"),
    ).toThrow(/no SHA-256 column/);
  });

  it("fails when a line has a different number of hashes than the order", () => {
    const short = CHECKSUMS.replace(` ${SHA3_LINUX}`, "");
    expect(() => parseYqSha256(ORDER, short, "yq_linux_amd64")).toThrow(/has 6 hashes/);
  });

  it("fails on a value that is not a SHA-256", () => {
    const bad = CHECKSUMS.replace(SHA256_LINUX, "zz");
    expect(() => parseYqSha256(ORDER, bad, "yq_linux_amd64")).toThrow(/not 64 hex/);
  });

  it("fails on empty inputs", () => {
    expect(() => parseYqSha256("", CHECKSUMS, "yq_linux_amd64")).toThrow();
    expect(() => parseYqSha256(ORDER, "", "yq_linux_amd64")).toThrow();
  });
});
