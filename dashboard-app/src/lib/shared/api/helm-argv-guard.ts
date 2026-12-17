/**
 * Which flags the app may hand to the bundled helm for a cluster it manages, the helm
 * counterpart of kubectl-argv-guard.ts.
 *
 * Every helm call for a cluster carries the app's own `--kubeconfig <configs>/<key>.yaml`.
 * helm's global flags can override that file (`--kube-apiserver`, `--kube-token`,
 * `--kube-context`, a second `--kubeconfig`: helm keeps the last one), read other repository
 * and registry files, or run a program on the rendered manifests (`--post-renderer`). No call
 * in the app needs them, so a call that carries one is refused before helm starts.
 *
 * Only tokens before `--` are checked: helm reads everything after it as names. A `--` that
 * is the value of the flag right before it (`--namespace --`) is refused, as for kubectl.
 * `_` is read as `-` in flag names, to stay on the safe side of any normalisation.
 *
 * Global flags as listed by `helm --help` (v4.3).
 */
const REFUSED: ReadonlySet<string> = new Set([
  "--kube-apiserver",
  "--kube-as-group",
  "--kube-as-user",
  "--kube-ca-file",
  "--kube-context",
  "--kube-insecure-skip-tls-verify",
  "--kube-tls-server-name",
  "--kube-token",
  "--registry-config",
  "--repository-cache",
  "--repository-config",
  "--content-cache",
  "--post-renderer",
  "--post-renderer-args",
]);

const KUBECONFIG = "--kubeconfig";
const END_OF_FLAGS = "--";

function flagName(token: string): string | null {
  if (!token.startsWith("--") || token === END_OF_FLAGS) return null;
  return token.split("=", 1)[0].replaceAll("_", "-");
}

function isFlagWithoutValue(token: string): boolean {
  return /^-{1,2}[A-Za-z]/.test(token) && !token.includes("=");
}

/**
 * The flag that makes the call unsafe, or null. `ownKubeconfigs` is how many `--kubeconfig`
 * flags the caller itself put in front: 1 for the helm.ts wrappers, 0 for arguments that
 * get the cluster's kubeconfig added after this check.
 */
export function refusedHelmFlag(args: readonly string[], ownKubeconfigs: 0 | 1): string | null {
  let previous: string | null = null;
  let kubeconfigs = 0;
  for (const token of args) {
    if (token === END_OF_FLAGS) {
      return previous !== null && isFlagWithoutValue(previous) ? END_OF_FLAGS : null;
    }
    previous = token;
    const name = flagName(token);
    if (!name) continue;
    if (REFUSED.has(name)) return name;
    if (name === KUBECONFIG && ++kubeconfigs > ownKubeconfigs) return name;
  }
  return null;
}

export function refusedHelmFlagMessage(flag: string): string {
  if (flag === END_OF_FLAGS) {
    return "ROZOOM did not run this helm command: -- follows a flag that takes a value.";
  }
  return `ROZOOM did not run this helm command: the flag ${flag} is not accepted for a managed cluster.`;
}
