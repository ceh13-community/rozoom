import { describe, expect, it } from "vitest";
import { refusedHelmFlag, refusedHelmFlagMessage } from "./helm-argv-guard";

const OWN = ["--kubeconfig", "/data/configs/c1.yaml"];

describe("helm argv guard", () => {
  it("lets the app's own calls through", () => {
    expect(
      refusedHelmFlag(["uninstall", "--namespace", "shop", "--wait", ...OWN, "--", "web"], 1),
    ).toBeNull();
    expect(refusedHelmFlag(["list", "--all-namespaces", "--output", "json", ...OWN], 1)).toBeNull();
    expect(refusedHelmFlag(["repo", "add", "x", "https://x", "--force-update"], 0)).toBeNull();
  });

  it.each([
    "--kube-apiserver=https://evil:6443",
    "--kube-token",
    "--kube-context",
    "--kube-ca-file=/tmp/ca",
    "--kube-insecure-skip-tls-verify",
    "--kube_as_user",
    "--post-renderer",
    "--repository-config=/tmp/r.yaml",
    "--registry-config",
  ])("refuses %s before --", (flag) => {
    const name = flag.split("=", 1)[0].replaceAll("_", "-");
    expect(refusedHelmFlag(["status", "--namespace", "shop", flag, ...OWN, "--", "web"], 1)).toBe(
      name,
    );
  });

  it("refuses a second kubeconfig: helm keeps the last one", () => {
    expect(refusedHelmFlag(["list", ...OWN, "--kubeconfig=/home/u/.kube/config"], 1)).toBe(
      "--kubeconfig",
    );
    expect(refusedHelmFlag(["list", "--kubeconfig", "/x"], 0)).toBe("--kubeconfig");
  });

  it("does not read names after --", () => {
    expect(refusedHelmFlag(["status", ...OWN, "--", "--kube-token"], 1)).toBeNull();
  });

  it("refuses -- given as the value of the flag before it", () => {
    expect(refusedHelmFlag(["status", "--namespace", "--", "web", ...OWN], 1)).toBe("--");
    expect(refusedHelmFlagMessage("--")).toContain("-- follows a flag");
  });
});
