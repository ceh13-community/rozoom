import { invoke } from "@tauri-apps/api/core";

/** Which "Test connection" button asks: it selects the time limit and the CA variables. */
export type HttpProbeKind = "s3" | "git";

export type HttpProbeResult = { status: number; error: null } | { status: null; error: string };

/**
 * One HEAD request from the app process (src-tauri/src/http_probe.rs): 8 s for S3 and
 * 6 s for git, no redirects, proxy and extra CA bundle from the environment. Never
 * throws; a request that got no HTTP answer comes back with the reason.
 */
export async function probeHttpStatus(url: string, kind: HttpProbeKind): Promise<HttpProbeResult> {
  try {
    const status = await invoke<number>("http_head_status", { url, kind });
    return { status, error: null };
  } catch (error) {
    return { status: null, error: error instanceof Error ? error.message : String(error) };
  }
}
