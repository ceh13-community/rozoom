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

  it("checks a value split into several arguments, as the string form does", () => {
    const name = "web --server=https://example.invalid --insecure-skip-tls-verify";
    expect(refusedKubectlFlag(split(`get service ${name} -n team-a -o json`), "string")).toBe(
      "--server",
    );
  });

  it("reads everything after -- as names", () => {
    expect(
      refusedKubectlFlag(["get", "role", "-n", "a", "--", "--server=x", "--token=y"], "array"),
    ).toBeNull();
  });

  it("allows impersonation, log verbosity and debug profiles only in an argument array", () => {
    for (const token of ["--as=jane", "--as-group=dev", "--v=2", "-v=2", "--profile=general"]) {
      expect(refusedKubectlFlag(["auth", "can-i", token], "array"), token).toBeNull();
      expect(refusedKubectlFlag(["auth", "can-i", token], "string"), token).not.toBeNull();
    }
  });
});
