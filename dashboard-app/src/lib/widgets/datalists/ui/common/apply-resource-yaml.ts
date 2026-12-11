import { path } from "@tauri-apps/api";
import { BaseDirectory, mkdir, remove, writeTextFile } from "@tauri-apps/plugin-fs";
import { load as parseYaml, YAMLException } from "js-yaml";
import { kubectlRawArgsFront } from "$shared/api/kubectl-proxy";
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from "$shared/lib/private-files";
import {
  buildDriftMessage,
  checkYamlDrift,
  conflictDriftMessage,
  isApplyConflict,
  manifestForApply,
} from "$features/pod-yaml-editor";
import { formatApplyErrorMessage } from "$features/pods-workbench";

/** Which object a YAML tab edits: any kind, built in or custom. */
export type ResourceYamlTarget = {
  /** kubectl resource, e.g. `customresourcedefinitions` or `widgets.example.com`. */
  resource: string;
  name: string;
  namespace?: string;
  namespaceScoped: boolean;
};

/** `kubectl get` for the target; the name last, after `--`, so `--all` stays a name. */
export function buildResourceGetArgs(target: ResourceYamlTarget, output: "yaml" | "json") {
  const args = ["get", target.resource];
  if (target.namespaceScoped && target.namespace) args.push("-n", target.namespace);
  args.push("-o", output, "--request-timeout=10s", "--", target.name);
  return args;
}

export function resourceYamlRef(target: ResourceYamlTarget) {
  return target.namespaceScoped && target.namespace
    ? `${target.namespace}/${target.name}`
    : target.name;
}

export async function loadResourceYaml(clusterId: string, target: ResourceYamlTarget) {
  const response = await kubectlRawArgsFront(buildResourceGetArgs(target, "yaml"), {
    clusterId,
  });
  if (response.errors || response.code !== 0) {
    throw new Error(response.errors || `Failed to load YAML for ${resourceYamlRef(target)}.`);
  }
  return response.output;
}

export type ApplyResourceYamlResult =
  /** `clusterYaml`: the object read back after the apply, null when that read failed. */
  | { status: "applied"; clusterYaml: string | null }
  | { status: "invalid"; error: string }
  | { status: "drift"; message: string; clusterYaml: string }
  | { status: "failed"; error: string };

/**
 * Applies edited YAML the way the configuration lists do: syntax check, refuse when the
 * object changed in the cluster since it was loaded (drift), server dry-run, then apply,
 * from a private temp file that is removed afterwards.
 */
export async function applyResourceYaml(options: {
  clusterId: string;
  target: ResourceYamlTarget;
  originalYaml: string;
  yamlText: string;
}): Promise<ApplyResourceYamlResult> {
  const { clusterId, target, originalYaml, yamlText } = options;
  const ref = resourceYamlRef(target);
  if (!yamlText.trim()) return { status: "invalid", error: "YAML is empty." };
  try {
    parseYaml(yamlText);
  } catch (error) {
    if (error instanceof YAMLException) {
      const line = typeof error.mark.line === "number" ? error.mark.line + 1 : null;
      return {
        status: "invalid",
        error: line ? `YAML syntax error at line ${line}: ${error.message}` : error.message,
      };
    }
    return {
      status: "invalid",
      error: error instanceof Error ? error.message : "Invalid YAML syntax.",
    };
  }

  const latest = await kubectlRawArgsFront(buildResourceGetArgs(target, "yaml"), { clusterId });
  if (latest.errors || latest.code !== 0) {
    return {
      status: "failed",
      error: latest.errors || "Failed to load current YAML from cluster.",
    };
  }
  const drift = checkYamlDrift(originalYaml, latest.output || "");
  if (drift.hasDrift) {
    return {
      status: "drift",
      message: buildDriftMessage(drift) ?? "The object changed in the cluster since it was loaded.",
      clusterYaml: latest.output || "",
    };
  }

  // 409 from the server: the object moved on after the read above. Read it again and show the
  // drift banner instead of kubectl's text; Reload or Rebase then gives the editor that version.
  const conflictAsDrift = async (errorText: string): Promise<ApplyResourceYamlResult | null> => {
    if (!isApplyConflict(errorText)) return null;
    const current = await kubectlRawArgsFront(buildResourceGetArgs(target, "yaml"), { clusterId });
    if (current.errors || current.code !== 0) return null;
    const clusterYaml = current.output || "";
    return {
      status: "drift",
      message: conflictDriftMessage(originalYaml, clusterYaml),
      clusterYaml,
    };
  };

  const relativePath = `tmp/resource-edit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.yaml`;
  try {
    await mkdir("tmp", { recursive: true, baseDir: BaseDirectory.AppData, mode: PRIVATE_DIR_MODE });
    await writeTextFile(relativePath, manifestForApply(yamlText, drift), {
      baseDir: BaseDirectory.AppData,
      mode: PRIVATE_FILE_MODE,
    });
    const absolutePath = await path.join(await path.appDataDir(), relativePath);
    const dryRun = await kubectlRawArgsFront(["apply", "--dry-run=server", "-f", absolutePath], {
      clusterId,
    });
    if (dryRun.errors || dryRun.code !== 0) {
      const conflict = await conflictAsDrift(dryRun.errors);
      if (conflict) return conflict;
      return {
        status: "failed",
        error: formatApplyErrorMessage(dryRun.errors || "Server dry-run failed.", ref),
      };
    }
    const response = await kubectlRawArgsFront(["apply", "-f", absolutePath], { clusterId });
    if (response.errors || response.code !== 0) {
      const conflict = await conflictAsDrift(response.errors);
      if (conflict) return conflict;
      return {
        status: "failed",
        error: formatApplyErrorMessage(response.errors || "Failed to apply YAML.", ref),
      };
    }
    // The server gave the object a new resourceVersion: read it back, so the next Apply from
    // the same tab compares against this version and not the one the tab was opened with.
    const readBack = await kubectlRawArgsFront(buildResourceGetArgs(target, "yaml"), {
      clusterId,
    });
    const clusterYaml = readBack.errors || readBack.code !== 0 ? null : readBack.output || null;
    return { status: "applied", clusterYaml };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to apply YAML.";
    return {
      status: "failed",
      error: /not available|plugin|tauri/i.test(message)
        ? "Apply YAML requires desktop runtime with file-system access."
        : message,
    };
  } finally {
    try {
      await remove(relativePath, { baseDir: BaseDirectory.AppData });
    } catch {
      // A temp file that is already gone is fine.
    }
  }
}
