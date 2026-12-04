import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real posthog-js, real wire: this is the one test that looks at what actually
// leaves the app, not at what we passed to a mocked SDK.
vi.mock("./install-identity", () => ({
  getInstallId: () => "install-1",
  // Distinct from computeAnonymousHash("", id) on purpose: proves the bootstrap id comes
  // from getInstallHash, the function Fleet Settings shows, not from a parallel formula.
  getInstallHash: async () => "install-hash:install-1",
  computeAnonymousHash: async (clusterId: string, installId: string) =>
    `hash:${clusterId}:${installId}`,
}));

// Every property a WAU-C event may carry, sorted: our three (cluster_id, source, distinct_id via
// the bootstrap) and the SDK's technical ones.
const ALLOWED_EVENT_PROPERTIES = [
  "$browser",
  "$browser_language",
  "$browser_language_prefix",
  "$browser_version",
  "$config_defaults",
  "$configured_session_timeout_ms",
  "$device_type",
  "$geoip_disable",
  "$initialization_time",
  "$insert_id",
  "$is_identified",
  "$lib",
  "$lib_rate_limit_remaining_tokens",
  "$lib_version",
  "$os",
  "$process_person_profile",
  "$raw_user_agent",
  "$recording_status",
  "$screen_height",
  "$screen_width",
  "$sdk_debug_extensions_init_method",
  "$sdk_debug_extensions_init_time_ms",
  "$sdk_dist_channel",
  "$time",
  "$timezone",
  "$timezone_offset",
  "$viewport_height",
  "$viewport_width",
  "cluster_id",
  "distinct_id",
  "source",
  "token",
];
// The SDK adds these only once its extensions have finished loading, so an early event goes
// without them.
const LATE_EVENT_PROPERTIES = new Set([
  "$sdk_debug_extensions_init_method",
  "$sdk_debug_extensions_init_time_ms",
]);

type Sent = { url: string; body: unknown };
const sent: Sent[] = [];

async function decodeBody(body: unknown): Promise<unknown> {
  let bytes: Buffer | null = null;
  // Blob/File may come from jsdom's realm, so duck-type instead of instanceof.
  const blobLike = body as { arrayBuffer?: () => Promise<ArrayBuffer> } | null;
  if (blobLike && typeof blobLike.arrayBuffer === "function") {
    bytes = Buffer.from(await blobLike.arrayBuffer());
  } else if (body instanceof ArrayBuffer) bytes = Buffer.from(body);
  else if (ArrayBuffer.isView(body))
    bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  else if (typeof body === "string") {
    if (body.startsWith("data=")) {
      const raw = decodeURIComponent(body.slice("data=".length));
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        return JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as unknown;
      }
    }
    return JSON.parse(body) as unknown;
  }
  if (!bytes) {
    const ctor =
      (body as { constructor?: { name?: string } } | null)?.constructor?.name ?? typeof body;
    throw new Error(`unexpected body type ${ctor}`);
  }
  // gzip magic bytes 1f 8b, otherwise plain JSON bytes
  const text =
    bytes[0] === 0x1f && bytes[1] === 0x8b
      ? gunzipSync(bytes).toString("utf8")
      : bytes.toString("utf8");
  return JSON.parse(text) as unknown;
}

function flattenKeys(value: unknown, prefix = ""): string[] {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => [
    prefix + k,
    ...flattenKeys(v, `${prefix}${k}.`),
  ]);
}

describe("WAU-C on the wire (real posthog-js)", () => {
  beforeEach(() => {
    sent.length = 0;
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem("rozoom.telemetry_consent", "granted");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        sent.push({ url: String(url), body: init?.body });
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("sends only the event, our properties and the SDK's technical ones; no URL, ids or person payload; nothing on disk", async () => {
    vi.resetModules();
    const { env } = await import("$env/dynamic/public");
    env.PUBLIC_POSTHOG_KEY = "phc_wire_test";
    env.PUBLIC_POSTHOG_HOST = "https://eu.i.posthog.com";
    const wauC = await import("./wau-c");

    await wauC.trackCoreAction("rozoom_dashboard_viewed", "prod");
    // The batch flushes on a (fake) timer, but the SDK gzips the body through
    // CompressionStream: zlib on the libuv thread pool, real asynchrony that
    // advancing fake timers does not wait for. On a loaded CI runner the
    // compressed body landed after the assertion. Poll instead: vi.waitFor
    // advances the fake timers by `interval` on every check and waits real
    // time in between, so both the flush timer and the thread pool get there.
    const findEventRequests = () =>
      sent.filter((s) => /\/(e|batch)\/?\?/.test(s.url) || /\/(e|batch)\/?$/.test(s.url));
    await vi.waitFor(() => expect(findEventRequests().length).toBeGreaterThan(0), {
      timeout: 10_000,
      interval: 100,
    });
    const eventRequests = findEventRequests();
    // One endpoint, one host, no query string: no /flags or /decide, no remote config, no
    // script loads, and no parameters riding on the URL. The client sends no IP of its own.
    // The server sees the connection's address, and the project's "Discard client IP data"
    // setting drops it (the SDK's ip=0 flag is gone since posthog-js 1.391.7, and the
    // capture service never read it).
    for (const request of sent) {
      const url = new URL(request.url);
      expect(`${url.origin}${url.pathname}`).toBe("https://eu.i.posthog.com/e/");
      expect(url.search).toBe("");
    }

    const decoded = await decodeBody(eventRequests[0]?.body);
    // The envelope is exactly { api_key, batch: [...], sent_at }; api_key is the same public
    // project token the event carries as `token`.
    expect(Object.keys(decoded as object).sort()).toEqual(["api_key", "batch", "sent_at"]);
    const events = (decoded as { batch: Record<string, unknown>[] }).batch;
    const ours = events.find((e) => e.event === "rozoom_dashboard_viewed");
    expect(ours).toBeDefined();
    const props = ours?.properties as Record<string, unknown>;

    // Exactly these keys and nothing else: a new SDK field, or our own, fails here until it
    // is looked at and added on purpose. Read off posthog-js 1.457.2; the privacy page lists
    // what they are.
    expect(Object.keys(ours as object).sort()).toEqual([
      "event",
      "properties",
      "timestamp",
      "uuid",
    ]);
    expect(
      Object.keys(props)
        .filter((key) => !LATE_EVENT_PROPERTIES.has(key))
        .sort(),
    ).toEqual(ALLOWED_EVENT_PROPERTIES.filter((key) => !LATE_EVENT_PROPERTIES.has(key)));
    // No address of any kind in any value, under whatever key.
    const urlLike = Object.entries(props).filter(
      ([, value]) => typeof value === "string" && value.includes("://"),
    );
    expect(urlLike).toEqual([]);

    expect(props.distinct_id ?? ours?.distinct_id).toBe("install-hash:install-1");
    expect(props.$geoip_disable).toBe(true);
    expect(props.source).toBe("web");
    expect(props.cluster_id).toBe("hash:prod:install-1");
    expect(props.$lib).toBe("web"); // the SDK's own technical properties still travel
    // No person profiles: the server is told not to process a person for this event.
    expect(props.$process_person_profile).toBe(false);

    const keys = flattenKeys(ours);
    const forbidden = keys.filter(
      (k) =>
        /(^|\.)\$(set|set_once)(\.|$)/.test(k) ||
        /\$initial_/.test(k) ||
        /(^|\.)\$(ip|current_url|pathname|host|referrer|referring_domain|device_id|session_id|window_id)$/.test(
          k,
        ) ||
        /\$session_entry_/.test(k),
    );
    expect(forbidden).toEqual([]);

    // Memory persistence: the SDK leaves nothing of its own behind.
    const stored = [
      ...Object.keys(window.localStorage),
      ...Object.keys(window.sessionStorage),
      ...document.cookie.split(";").map((c) => c.trim().split("=")[0] ?? ""),
    ].filter((k) => k.startsWith("ph_"));
    expect(stored).toEqual([]);
  });
});
