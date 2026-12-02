#!/usr/bin/env node
// Checks that every chart offered by the in-app Helm catalog can still be
// fetched: a classic repository answers its index.yaml and lists the chart,
// an OCI reference answers a non-empty tag list. Chart repositories move
// (an upstream changes its GitHub Pages host, a vendor retires a repo), and
// the catalog then offers an install that fails at `helm repo add`.
//
// This is a network check, so it stays out of the hermetic test suite. It
// runs on changes to the catalog, on a weekly schedule and on demand before a
// release. The parsing and the verdicts are covered by
// helm-catalog-repos.test.ts with a fake fetch.
//
// Usage: node ./scripts/helm-catalog-repos.mjs

/* global AbortSignal, console, fetch, process, URL */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CATALOG_FILE = path.join(
  ROOT,
  "src",
  "lib",
  "widgets",
  "cluster",
  "ui",
  "helm-catalog-panel.svelte",
);

const CATALOG_START = "const CATALOG: CatalogChart[] = [";
const REQUEST_TIMEOUT_MS = 60_000;

function readField(block, name) {
  const match = block.match(new RegExp(`^ {6}${name}: "([^"]*)",$`, "m"));
  return match ? match[1] : null;
}

/**
 * Reads the catalog entries (id, repoName, repoUrl, chart, curatedInstall)
 * from the panel source. curatedInstall marks an entry with an installFn: the
 * panel installs it through a function in shared/api/helm.ts, whose
 * repository must match the catalog's (helm-catalog-repos.test.ts). Throws
 * when the array cannot be found or an entry is incomplete, so a reformatted
 * catalog fails loudly instead of checking nothing.
 */
export function parseCatalog(source) {
  const start = source.indexOf(CATALOG_START);
  if (start < 0) throw new Error("CATALOG array not found in the Helm catalog panel");
  const end = source.indexOf("\n  ];", start);
  if (end < 0) throw new Error("end of the CATALOG array not found");
  const body = source.slice(start + CATALOG_START.length, end);

  const idPattern = /^ {6}id: "([^"]+)",$/gm;
  const starts = [...body.matchAll(idPattern)].map((m) => m.index);
  if (starts.length === 0) throw new Error("CATALOG array has no entries");

  const charts = body.match(/^ {6}chart: "/gm) ?? [];
  if (charts.length !== starts.length) {
    throw new Error(`CATALOG has ${starts.length} ids but ${charts.length} chart fields`);
  }

  const entries = starts.map((from, i) => {
    const block = body.slice(from, starts[i + 1] ?? body.length);
    const entry = {
      id: readField(block, "id"),
      repoName: readField(block, "repoName") ?? "",
      repoUrl: readField(block, "repoUrl") ?? "",
      chart: readField(block, "chart"),
      curatedInstall: /^ {6}installFn: /m.test(block),
    };
    if (!entry.chart) throw new Error(`catalog entry ${entry.id} has no chart`);
    if (!entry.chart.startsWith("oci://") && !entry.repoUrl) {
      throw new Error(`catalog entry ${entry.id} has neither a repoUrl nor an oci:// chart`);
    }
    return entry;
  });

  const installFns = body.match(/\binstallFn\b/g)?.length ?? 0;
  const curated = entries.filter((e) => e.curatedInstall).length;
  if (installFns !== curated) {
    throw new Error(`CATALOG mentions installFn ${installFns} times but ${curated} entries set it`);
  }
  return entries;
}

async function fetchWithTimeout(fetchImpl, url, init = {}) {
  return fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}

/** One retry on a network error or a 5xx, so a single blip does not fail the run. */
async function fetchWithRetry(fetchImpl, url, init = {}) {
  try {
    const response = await fetchWithTimeout(fetchImpl, url, init);
    if (response.status < 500) return response;
  } catch {
    // fall through to the retry
  }
  return fetchWithTimeout(fetchImpl, url, init);
}

function registryHost(host) {
  return host === "docker.io" ? "registry-1.docker.io" : host;
}

function parseBearerChallenge(header) {
  if (!header || !/^bearer\s/i.test(header)) return null;
  const params = {};
  for (const match of header.matchAll(/(\w+)="([^"]*)"/g)) params[match[1]] = match[2];
  return params.realm ? params : null;
}

async function listOciTags(fetchImpl, ref) {
  const rest = ref.slice("oci://".length);
  const slash = rest.indexOf("/");
  if (slash < 0) return { error: `not a valid OCI reference: ${ref}` };
  const host = registryHost(rest.slice(0, slash));
  const repository = rest.slice(slash + 1);
  const url = `https://${host}/v2/${repository}/tags/list`;

  let response = await fetchWithRetry(fetchImpl, url);
  if (response.status === 401) {
    const challenge = parseBearerChallenge(response.headers.get("www-authenticate"));
    if (!challenge) return { error: `${url} answered 401 without a bearer challenge` };
    const tokenUrl = new URL(challenge.realm);
    if (challenge.service) tokenUrl.searchParams.set("service", challenge.service);
    tokenUrl.searchParams.set("scope", challenge.scope ?? `repository:${repository}:pull`);
    const tokenResponse = await fetchWithRetry(fetchImpl, tokenUrl.toString());
    if (!tokenResponse.ok)
      return { error: `anonymous token for ${host} answered ${tokenResponse.status}` };
    const { token, access_token: accessToken } = await tokenResponse.json();
    response = await fetchWithRetry(fetchImpl, url, {
      headers: { Authorization: `Bearer ${token ?? accessToken}` },
    });
  }
  if (!response.ok) return { error: `${url} answered ${response.status}` };
  const body = await response.json();
  const tags = Array.isArray(body?.tags) ? body.tags : [];
  if (tags.length === 0) return { error: `${url} lists no tags` };
  return { tagCount: tags.length };
}

async function loadIndex(fetchImpl, repoUrl, cache) {
  if (!cache.has(repoUrl)) {
    cache.set(
      repoUrl,
      (async () => {
        const url = `${repoUrl.replace(/\/+$/, "")}/index.yaml`;
        const response = await fetchWithRetry(fetchImpl, url);
        if (!response.ok) return { error: `${url} answered ${response.status}` };
        const index = yaml.load(await response.text());
        if (!index || typeof index !== "object" || typeof index.entries !== "object") {
          return { error: `${url} is not a Helm repository index` };
        }
        return { index };
      })().catch((error) => ({ error: `${repoUrl}: ${error.message}` })),
    );
  }
  return cache.get(repoUrl);
}

/**
 * Verdict for one catalog entry: { id, ok, detail, warning? }.
 * A deprecated chart is still installable, so it is a warning, not a failure.
 */
export async function checkEntry(entry, { fetchImpl = fetch, indexCache = new Map() } = {}) {
  if (entry.chart.startsWith("oci://")) {
    const result = await listOciTags(fetchImpl, entry.chart).catch((error) => ({
      error: `${entry.chart}: ${error.message}`,
    }));
    if (result.error) return { id: entry.id, ok: false, detail: result.error };
    return { id: entry.id, ok: true, detail: `${entry.chart} (${result.tagCount} tags)` };
  }

  const [prefix, ...rest] = entry.chart.split("/");
  const chartName = rest.join("/");
  if (!chartName || prefix !== entry.repoName) {
    return {
      id: entry.id,
      ok: false,
      detail: `chart "${entry.chart}" does not start with its repoName "${entry.repoName}/"`,
    };
  }

  const loaded = await loadIndex(fetchImpl, entry.repoUrl, indexCache);
  if (loaded.error) return { id: entry.id, ok: false, detail: loaded.error };
  const versions = loaded.index.entries[chartName];
  if (!Array.isArray(versions) || versions.length === 0) {
    return { id: entry.id, ok: false, detail: `${entry.repoUrl} does not list "${chartName}"` };
  }
  // Index entries are newest first; prefer the newest stable version.
  const newest = versions.find((v) => !String(v?.version ?? "").includes("-")) ?? versions[0] ?? {};
  const verdict = { id: entry.id, ok: true, detail: `${entry.chart} ${newest.version ?? "?"}` };
  if (newest.deprecated === true) verdict.warning = `${entry.chart} is deprecated upstream`;
  return verdict;
}

/** Checks all entries; an empty catalog is a failure, never a pass. */
export async function runChecks(entries, options = {}) {
  const indexCache = new Map();
  const results = [];
  for (const entry of entries) {
    results.push(await checkEntry(entry, { ...options, indexCache }));
  }
  const failures = results.filter((r) => !r.ok);
  const ok = entries.length > 0 && failures.length === 0;
  return { ok, results, failures };
}

async function main() {
  const entries = parseCatalog(readFileSync(CATALOG_FILE, "utf8"));
  const { ok, results, failures } = await runChecks(entries);
  for (const r of results) {
    const mark = r.ok ? (r.warning ? "WARN" : "ok  ") : "FAIL";
    console.log(`${mark} ${r.id}: ${r.warning ?? r.detail}`);
  }
  console.log(
    `\n${results.length} charts checked, ${failures.length} failed, ` +
      `${results.filter((r) => r.warning).length} warnings`,
  );
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
