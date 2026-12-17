import type { PodItem } from "$shared/model/clusters";

const DEFAULT_NAMESPACE = "default";

/** Well-known sidecar container name patterns. */
const SIDECAR_PATTERNS = [
  /^istio-proxy$/,
  /^envoy$/,
  /^linkerd-proxy$/,
  /^vault-agent/,
  /^filebeat$/,
  /^fluentbit$/,
  /^fluent-bit$/,
  /^datadog-agent$/,
  /^cloudsql-proxy$/,
];

/**
 * Pick the most likely "main" container from a pod spec.
 * Returns the first container whose name doesn't match a known sidecar pattern,
 * or the very first container if all match (better than nothing).
 */
export function pickMainContainer(pod: Partial<PodItem>): string | undefined {
  const containers = pod.spec?.containers as Array<{ name?: string }> | undefined;
  if (!containers || containers.length === 0) return undefined;
  if (containers.length === 1) return containers[0].name ?? undefined;
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  const main = containers.find((c) => c.name && !SIDECAR_PATTERNS.some((re) => re.test(c.name!)));
  return (main ?? containers[0]).name ?? undefined;
}

export function buildPodShellExecArgs(pod: Partial<PodItem>, command: string, container?: string) {
  const podName = pod.metadata?.name;
  if (!podName) {
    throw new Error("Pod shell requires a pod with a name.");
  }
  const namespace = pod.metadata?.namespace || DEFAULT_NAMESPACE;
  const containerArg = container || pickMainContainer(pod);
  const args = ["exec", "-i", `--namespace=${namespace}`];
  if (containerArg) args.push(`--container=${containerArg}`);
  // exec takes the pod before `--` and the command after it, so the pod goes in the
  // TYPE/NAME form: a name read from the server can never be taken for a flag.
  args.push(`pod/${podName}`, "--", "sh", "-lc", command);
  return args;
}

/**
 * Read-only attach: the output of the main process from now on. No -i or -t: the app has no
 * terminal to give the process, and with -i -t kubectl failed ("Unable to use a TTY") or hung.
 *
 * Flags first (values joined with `=`), then `--`, then the pod name: a name read from the
 * server can never be taken for a flag. Flags the caller adds (the kubeconfig) go in
 * `extraFlags`, before `--`; appended after the array they would become names.
 */
export function buildPodAttachArgs(
  pod: Partial<PodItem>,
  container?: string,
  extraFlags: readonly string[] = [],
) {
  const podName = pod.metadata?.name;
  if (!podName) {
    throw new Error("Pod attach requires a pod with a name.");
  }
  const namespace = pod.metadata?.namespace || DEFAULT_NAMESPACE;
  const containerArg = container || pickMainContainer(pod);
  const args = ["attach", `--namespace=${namespace}`];
  if (containerArg) args.push(`--container=${containerArg}`);
  return [...args, ...extraFlags, "--", podName];
}

/**
 * A container started with tty: true cannot be attached without a terminal ("error stream
 * protocol error"). Its output also goes to the container log, so it is followed there.
 */
export function buildPodOutputFollowArgs(
  pod: Partial<PodItem>,
  container?: string,
  extraFlags: readonly string[] = [],
) {
  const podName = pod.metadata?.name;
  if (!podName) {
    throw new Error("Pod attach requires a pod with a name.");
  }
  const namespace = pod.metadata?.namespace || DEFAULT_NAMESPACE;
  const containerArg = container || pickMainContainer(pod);
  const args = ["logs", "--follow", "--tail=0", `--namespace=${namespace}`];
  if (containerArg) args.push(`--container=${containerArg}`);
  return [...args, ...extraFlags, "--", podName];
}

/**
 * Removes the pod copy a debug session made. `--force=true`, not bare `--force`: the argv guard
 * refuses `--` after a flag without `=`, since it cannot tell a boolean from a flag that would
 * take the pod name as its value.
 */
export function buildPodDebugCleanupArgs(pod: { name: string; namespace: string }) {
  return [
    "delete",
    "pod",
    `--namespace=${pod.namespace}`,
    "--ignore-not-found=true",
    "--grace-period=0",
    "--force=true",
    "--",
    pod.name,
  ];
}

export function containerUsesTty(pod: Partial<PodItem>, container?: string) {
  const name = container || pickMainContainer(pod);
  const containers = pod.spec?.containers as Array<{ name?: string; tty?: boolean }> | undefined;
  return containers?.find((c) => c.name === name)?.tty === true;
}

/** kubectl attach prints these for interactive sessions; they are wrong for a read-only stream. */
const ATTACH_BANNER_LINES = [
  "All commands and output from this session will be recorded in container logs",
  "If you don't see a command prompt, try pressing enter.",
];

export function isAttachBannerLine(line: string) {
  return ATTACH_BANNER_LINES.some((banner) => line.includes(banner));
}

export function getPodSessionInitialCommand(mode: "debug" | "pod-exec" | "pod-attach") {
  if (mode === "debug") return "kubectl get pods -A";
  if (mode === "pod-attach") return "";
  return "pwd";
}
