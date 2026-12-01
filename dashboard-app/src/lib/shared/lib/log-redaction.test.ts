import { describe, expect, it } from "vitest";
import { redactSecrets } from "./log-redaction";

// Fixture mirrors the real tauri_plugin_log line format
// ([date][time][LEVEL][target] message) with the secret shapes Rozoom handles.
const BEARER = "sha256~Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZg";
const JWT =
  "eyJhbGciOiJSUzI1NiIsImtpZCI6ImFiYyJ9.eyJpc3MiOiJrdWJlcm5ldGVzL3NlcnZpY2VhY2NvdW50In0.MEUCIQDxyz1234567890abcdefghijklmnop";
const CERT_DATA =
  "LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUM1ekNDQWMrZ0F3SUJBZ0lCQURBTkJna3Foa2lHOXcwQkFRc0ZBREFWTVJNd0VRWURWUVFERXdwcmRXSmwK";
const FIXTURE = [
  `[2026-08-29][10:12:01][INFO][webview:connect] request headers: {"Authorization":"Bearer ${BEARER}","Accept":"application/json"}`,
  `[2026-08-29][10:12:01][DEBUG][webview:kubeconfig] users: [{name: admin, user: {token: ${JWT}}}]`,
  `[2026-08-29][10:12:02][DEBUG][webview:kubeconfig] clusters: [{cluster: {certificate-authority-data: ${CERT_DATA}, server: https://10.0.0.1:6443}}]`,
  `[2026-08-29][10:12:02][DEBUG][webview:kubeconfig] client-key-data: ${CERT_DATA}`,
  `[2026-08-29][10:12:03][ERROR][webview:kubectl] kubectl command failed: code=1 args="--kubeconfig /home/u/.kube/config --token=${BEARER} get pods"`,
  `[2026-08-29][10:12:03][WARN][webview:auth] basic auth for https://registry: password: "hunter2-not-a-real-one"`,
  `[2026-08-29][10:12:04][DEBUG][webview:tls] -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----`,
  `[2026-08-29][10:12:05][ERROR][webview:kubectl] kubectl command failed: cluster=00000000-0000-4000-8000-000000000001 code=1 args="--kubeconfig /home/user/.local/share/com.rozoom.k8s-linter-ide/configs/00000000.yaml get pods -n kube-system"`,
].join("\n");

describe("redactSecrets", () => {
  it("removes every secret shape from the fixture", () => {
    const out = redactSecrets(FIXTURE);
    for (const secret of [BEARER, JWT, CERT_DATA, "hunter2-not-a-real-one", "MIIEowIBAAKCAQEA"]) {
      expect(out).not.toContain(secret);
    }
  });

  it("keeps the diagnostic context around the secrets", () => {
    const out = redactSecrets(FIXTURE);
    expect(out).toContain('"Authorization":"Bearer [REDACTED]"');
    expect(out).toContain("server: https://10.0.0.1:6443");
    expect(out).toContain("--token=[REDACTED]");
    expect(out).toContain("password: [REDACTED]");
    expect(out).toContain("-----BEGIN [REDACTED]-----");
    // Cluster ids, paths and kubectl args without secrets are untouched.
    expect(out).toContain(
      'cluster=00000000-0000-4000-8000-000000000001 code=1 args="--kubeconfig /home/user/.local/share/com.rozoom.k8s-linter-ide/configs/00000000.yaml get pods -n kube-system"',
    );
  });

  it("is a no-op on lines without secrets", () => {
    const line =
      "[2026-07-30][09:01:38][DEBUG][tauri_plugin_shell::process] Creating sidecar /usr/bin/rozoom-kubectl";
    expect(redactSecrets(line)).toBe(line);
  });

  it("masks credentials inside URLs (servers, proxies, tokens as user name)", () => {
    expect(redactSecrets("GET https://admin:hunter2@10.0.0.1:6443/api failed")).toBe(
      "GET https://[REDACTED]@10.0.0.1:6443/api failed",
    );
    expect(redactSecrets("HTTPS_PROXY=http://proxyuser:s3cr3t@proxy.corp:3128")).toBe(
      "HTTPS_PROXY=http://[REDACTED]@proxy.corp:3128",
    );
    expect(redactSecrets("socks5://u:p@ss@127.0.0.1:1080")).toBe(
      "socks5://[REDACTED]@127.0.0.1:1080",
    );
    expect(redactSecrets("clone https://ghp_abcdefgh12345678@github.com/org/repo")).toBe(
      "clone https://[REDACTED]@github.com/org/repo",
    );
  });

  it("leaves URLs without credentials alone, including an @ after the host", () => {
    for (const line of [
      "server: https://10.0.0.1:6443",
      "open https://example.com/path?mail=a@b.c#x@y",
      "contact admin@example.com",
    ]) {
      expect(redactSecrets(line)).toBe(line);
    }
  });

  it("masks a bare JWT and a bare long base64 blob", () => {
    expect(redactSecrets(`saw ${JWT} in response`)).toBe("saw [REDACTED] in response");
    expect(redactSecrets(`data=${CERT_DATA}`)).toBe("data=[REDACTED] base64");
  });
});

// Deterministic pseudo-random text glued from the given pieces.
function samples(pieces: string[], count: number, maxPieces: number, seed: number): string[] {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Array.from({ length: count }, () => {
    const length = 1 + Math.floor(next() * maxPieces);
    return Array.from({ length }, () => pieces[Math.floor(next() * pieces.length)]).join("");
  });
}

describe("redactSecrets, credentials in a URL", () => {
  // The rule that was here before: a scheme, "://", then everything up to the last "@" before
  // the host. Each "." "-" "+" inside a long token started a new attempt that read to the end
  // of the token, so the time grew with the square of its length.
  const before = (text: string) =>
    text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]+@/gi, "$1[REDACTED]@");

  it("takes time in proportion to the text, not to its square", () => {
    const token = "a.".repeat(50_000); // 100 KB, 2.6 s with the rule that was here before
    const started = performance.now();
    const out = redactSecrets(token);
    const elapsed = performance.now() - started;
    expect(out).toBe(token);
    expect(elapsed).toBeLessThan(250);
  });

  it("masks whatever the earlier rule masked, in the same way", () => {
    const corpus = samples(
      [
        "a",
        "b9",
        "https://",
        "s3://",
        "://",
        "user:pw@",
        "@",
        ":",
        ".",
        "-",
        "+",
        " ",
        "/",
        "?",
        "#",
        "x_",
      ],
      20_000,
      12,
      1,
    );
    const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;
    let masked = 0;
    let identical = 0;
    for (const text of corpus) {
      const earlier = before(text);
      if (earlier !== text) masked++;
      // Applying the earlier rule first changes nothing: all it masks is masked anyway.
      expect(redactSecrets(earlier)).toBe(redactSecrets(text));
      // Where every "://" has a scheme in front of it, the two outputs are the same text.
      if (count(text, /:\/\//g) === count(text, /\b[a-z][a-z0-9+.-]*:\/\//gi)) {
        expect(redactSecrets(text)).toBe(earlier);
        if (earlier !== text) identical++;
      }
    }
    // The corpus does contain credentials, with and without a scheme in front.
    expect(masked).toBeGreaterThan(1000);
    expect(identical).toBeGreaterThan(1000);
  });

  it("masks credentials after a scheme the earlier rule did not accept", () => {
    expect(redactSecrets("9p://user:pw@10.0.0.1")).toBe("9p://[REDACTED]@10.0.0.1");
  });
});

describe("redactSecrets, long base64", () => {
  // The rule that was here before had a lookbehind in front: "not preceded by a base64
  // character". A match always starts at the first character of a run, so the lookbehind
  // never decided anything. It is built from a string here: the test runs in Node.
  const before = (text: string) =>
    text.replace(
      new RegExp("(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/])", "g"),
      "[REDACTED] base64",
    );

  it("gives the same text as the rule with the lookbehind", () => {
    const corpus = samples(
      [
        "A",
        "b",
        "9",
        "+",
        "/",
        "AAAAAAAAAAAAA",
        "bbbbbbbbbbbbbbbbbbbbbbb",
        "=",
        "==",
        " ",
        "-",
        ".",
      ],
      20_000,
      14,
      2,
    );
    let masked = 0;
    for (const text of corpus) {
      const earlier = before(text);
      if (earlier !== text) masked++;
      expect(redactSecrets(text)).toBe(earlier);
    }
    expect(masked).toBeGreaterThan(500);
  });
});
