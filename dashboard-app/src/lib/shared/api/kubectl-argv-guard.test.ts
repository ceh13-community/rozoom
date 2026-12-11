import { describe, expect, it } from "vitest";
import { refusedKubectlFlag } from "./kubectl-argv-guard";

const split = (cmd: string) => cmd.trim().split(/\s+/);

describe("refusedKubectlFlag", () => {
  it("passes the flags the app's commands use", () => {
    for (const cmd of [
      "get pods -n prod -o json --request-timeout=10s",
      "get --raw=/healthz --request-timeout=5s",
      "get events --all-namespaces --field-selector type=Warning -o json",
      "get pods -A -l app=web -o wide --no-headers",
      "apply --server-side --force-conflicts -f /tmp/x.yaml",
      "exec -it web -c app -- sh -lc echo",
      "logs web -c app --since=1h --tail=200 -f",
    ]) {
      expect(refusedKubectlFlag(split(cmd), "string"), cmd).toBeNull();
    }
  });

  it.each([
    "--server",
    "--insecure-skip-tls-verify",
    "--certificate-authority",
    "--tls-server-name",
    "--proxy-url",
    "--token",
    "--username",
    "--password",
    "--client-certificate",
    "--client-key",
    "--kubeconfig",
    "--kuberc",
    "--context",
    "--cluster",
    "--user",
    "--cache-dir",
    "--profile-output",
  ])("refuses %s in either form, with or without a value", (flag) => {
    for (const token of [flag, `${flag}=x`]) {
      expect(refusedKubectlFlag(["get", "service", "web", token], "string")).toBe(flag);
      expect(refusedKubectlFlag(["get", "service", token, "-n", "a"], "array")).toBe(flag);
    }
  });

  it("refuses the server shorthand, alone or grouped", () => {
    for (const token of ["-s", "-s=x", "-sx", "-As", "-ws"]) {
      expect(refusedKubectlFlag(["get", "pods", token], "array"), token).toBe("--server");
    }
  });

  it("checks every token of a string split on whitespace", () => {
    const name = "web --kubeconfig=x";
    expect(refusedKubectlFlag(split(`get service ${name} -n team-a -o json`), "string")).toBe(
      "--kubeconfig",
    );
  });

  it("reads everything after -- as names", () => {
    expect(
      refusedKubectlFlag(["get", "role", "-n", "a", "--", "--kubeconfig=x", "--token=y"], "array"),
    ).toBeNull();
    expect(
      refusedKubectlFlag(split("exec -n kube-system etcd-0 -- etcdctl --cluster"), "string"),
    ).toBeNull();
  });

  it("refuses -- that is the value of the flag before it", () => {
    for (const form of ["string", "array"] as const) {
      for (const flag of ["-n", "--namespace", "-o", "--request-timeout"]) {
        const args = ["get", "pods", flag, "--", "--kubeconfig=x"];
        expect(refusedKubectlFlag(args, form), `${form} ${flag}`).toBe("--");
      }
      expect(refusedKubectlFlag(["get", "pods", "-n=a", "--", "x"], form)).toBeNull();
      expect(refusedKubectlFlag(["--", "x"], form)).toBeNull();
    }
  });

  it("refuses flags written with underscores, as kubectl reads them", () => {
    const multiWord = [
      "--as-group",
      "--as-uid",
      "--as-user-extra",
      "--cache-dir",
      "--certificate-authority",
      "--client-certificate",
      "--client-key",
      "--insecure-skip-tls-verify",
      "--log-flush-frequency",
      "--profile-output",
      "--proxy-url",
      "--tls-server-name",
    ];
    for (const flag of multiWord) {
      const underscored = `--${flag.slice(2).replaceAll("-", "_")}`;
      for (const token of [underscored, `${underscored}=x`]) {
        expect(refusedKubectlFlag(["get", "pods", token], "string"), token).toBe(flag);
      }
    }
    expect(refusedKubectlFlag(["get", "pods", "--request_timeout=5s"], "string")).toBeNull();
  });

  it("allows impersonation, log verbosity and debug profiles only in an argument array", () => {
    for (const token of ["--as=jane", "--as-group=dev", "--v=2", "-v=2", "--profile=general"]) {
      expect(refusedKubectlFlag(["auth", "can-i", token], "array"), token).toBeNull();
      expect(refusedKubectlFlag(["auth", "can-i", token], "string"), token).not.toBeNull();
    }
  });
});
