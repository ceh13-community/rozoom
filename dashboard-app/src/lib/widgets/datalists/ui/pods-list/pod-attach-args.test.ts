import { describe, expect, it } from "vitest";
import { refusedKubectlFlag } from "$shared/api/kubectl-argv-guard";
import {
  buildPodAttachArgs,
  buildPodDebugCleanupArgs,
  buildPodShellExecArgs,
  buildPodOutputFollowArgs,
  containerUsesTty,
  isAttachBannerLine,
} from "./pod-shell";

const pod = (tty?: boolean) => ({
  metadata: { name: "web", namespace: "shop" },
  spec: { containers: [{ name: "app", tty }] },
});

// With -i -t and no terminal, kubectl attach failed ("Unable to use a TTY") or hung,
// and the typed text never reached the process.
describe("read-only pod attach", () => {
  it("attaches without stdin or a tty", () => {
    expect(buildPodAttachArgs(pod() as never)).toEqual([
      "attach",
      "--namespace=shop",
      "--container=app",
      "--",
      "web",
    ]);
  });

  it("follows the container log from now on for a tty container", () => {
    expect(containerUsesTty(pod(true) as never)).toBe(true);
    expect(containerUsesTty(pod() as never)).toBe(false);
    expect(buildPodOutputFollowArgs(pod(true) as never)).toEqual([
      "logs",
      "--follow",
      "--tail=0",
      "--namespace=shop",
      "--container=app",
      "--",
      "web",
    ]);
  });

  it("recognises the interactive banner kubectl prints", () => {
    expect(
      isAttachBannerLine(
        "All commands and output from this session will be recorded in container logs, including credentials",
      ),
    ).toBe(true);
    expect(isAttachBannerLine("If you don't see a command prompt, try pressing enter.")).toBe(true);
    expect(isAttachBannerLine("64 bytes from 127.0.0.1: seq=1 ttl=64")).toBe(false);
  });

  it("puts flags, including the caller's, before -- and the pod name after it", () => {
    const odd = { ...pod(), metadata: { name: "--kubeconfig=/tmp/evil", namespace: "-n" } };
    const flags = ["--kubeconfig=/data/configs/c1.yaml"];
    for (const args of [
      buildPodAttachArgs(odd as never, undefined, flags),
      buildPodOutputFollowArgs(odd as never, undefined, flags),
    ]) {
      const end = args.indexOf("--");
      expect(args.slice(end + 1)).toEqual(["--kubeconfig=/tmp/evil"]);
      expect(args.slice(0, end)).toContain("--kubeconfig=/data/configs/c1.yaml");
      expect(args.slice(0, end)).toContain("--namespace=-n");
    }
  });

  // kubectlRawArgsFront refuses `--` after a flag without `=` before kubectl runs, so every
  // argv here goes through the real guard, not a mock.
  it("builds argv the managed-cluster guard lets through", () => {
    const odd = { ...pod(), metadata: { name: "--kubeconfig=/tmp/evil", namespace: "shop" } };
    for (const args of [
      buildPodAttachArgs(odd as never),
      buildPodOutputFollowArgs(odd as never),
      buildPodShellExecArgs(odd as never, "ls"),
      buildPodDebugCleanupArgs({ name: "--kubeconfig=/tmp/evil", namespace: "shop" }),
    ]) {
      expect(refusedKubectlFlag(args, "array")).toBeNull();
    }
  });
});
