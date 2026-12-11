/**
 * Which kubectl flags the app may hand to the bundled kubectl for a cluster it manages.
 *
 * The app points kubectl at the cluster's own kubeconfig. kubectl's global flags can
 * override that file: where to connect, which certificate to trust, which credentials and
 * which files to read or write. No call in the app needs them for a managed cluster, so a
 * call that carries one is refused before kubectl starts. Command flags (`-o`, `-l`,
 * `--field-selector`, `--raw`, ...) stay as they are: they act inside the connection the
 * kubeconfig defines.
 *
 * Only tokens before `--` are checked: kubectl reads everything after `--` as names. That
 * holds only when `--` is not the value of the flag right before it (`-n --` gives the
 * namespace the value `--` and goes on reading flags), so a `--` that follows a flag
 * written without `=` is refused.
 *
 * kubectl also accepts `_` in place of `-` in flag names (`--proxy_url`).
 *
 * Global flags as listed by `kubectl options` (v1.37).
 */
const GLOBAL_FLAGS: ReadonlySet<string> = new Set([
  "--as",
  "--as-group",
  "--as-uid",
  "--as-user-extra",
  "--cache-dir",
  "--certificate-authority",
  "--client-certificate",
  "--client-key",
  "--cluster",
  "--context",
  "--disable-compression",
  "--insecure-skip-tls-verify",
  "--kubeconfig",
  "--kuberc",
  "--log-flush-frequency",
  "--match-server-version",
  "--namespace",
  "--password",
  "--profile",
  "--profile-output",
  "--proxy-url",
  "--request-timeout",
  "--server",
  "--tls-server-name",
  "--token",
  "--user",
  "--username",
  "--v",
  "--vmodule",
  "--warnings-as-errors",
]);

const SHORTHANDS: Readonly<Record<string, string>> = { n: "--namespace", s: "--server", v: "--v" };

/** Global flags every call may use. */
const ALLOWED_GLOBAL: ReadonlySet<string> = new Set([
  "--namespace",
  "--request-timeout",
  "--match-server-version",
  "--warnings-as-errors",
  "--disable-compression",
]);

/**
 * Global flags an argument array may also carry: impersonation for the access review
 * (`auth can-i --as`), log verbosity for port-forward, and `--profile`, which `kubectl debug`
 * defines as its own flag. None of them changes where kubectl connects or what it sends.
 * The string form never needs them.
 */
const ALLOWED_GLOBAL_IN_ARRAY: ReadonlySet<string> = new Set([
  "--as",
  "--as-group",
  "--as-uid",
  "--as-user-extra",
  "--v",
  "--vmodule",
  "--log-flush-frequency",
  "--profile",
]);

export type KubectlArgvForm = "string" | "array";

const END_OF_FLAGS = "--";

function isFlagWithoutValue(token: string): boolean {
  return /^-{1,2}[A-Za-z]/.test(token) && !token.includes("=");
}

function flagName(token: string): string | null {
  if (token.startsWith("--")) return token.split("=", 1)[0].replaceAll("_", "-");
  if (!token.startsWith("-") || token.length < 2) return null;
  const letters = token.slice(1).split("=", 1)[0];
  if (letters.length === 1) return SHORTHANDS[letters] ?? null;
  // Grouped shorthands (`-it`): kubectl reads each letter as a flag, so a group that holds
  // the server shorthand is that flag. The app never groups it with anything.
  return letters.includes("s") ? "--server" : null;
}

/**
 * The flag that makes the call unsafe, or null. `form` is how the caller built the
 * arguments: a string split on whitespace, or an array of separate arguments.
 */
export function refusedKubectlFlag(args: readonly string[], form: KubectlArgvForm): string | null {
  let previous: string | null = null;
  for (const token of args) {
    if (token === END_OF_FLAGS) {
      return previous !== null && isFlagWithoutValue(previous) ? END_OF_FLAGS : null;
    }
    previous = token;
    const name = flagName(token);
    if (!name || !GLOBAL_FLAGS.has(name) || ALLOWED_GLOBAL.has(name)) continue;
    if (form === "array" && ALLOWED_GLOBAL_IN_ARRAY.has(name)) continue;
    return name;
  }
  return null;
}

export function refusedKubectlFlagMessage(flag: string): string {
  if (flag === END_OF_FLAGS) {
    return "ROZOOM did not run this kubectl command: -- follows a flag that takes a value.";
  }
  return `ROZOOM did not run this kubectl command: the flag ${flag} is not accepted for a managed cluster.`;
}
