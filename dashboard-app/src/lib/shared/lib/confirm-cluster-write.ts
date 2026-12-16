import { toast } from "svelte-sonner";
import type { DestructiveAction } from "./cluster-safety";
import { confirmAction } from "./confirm-action";
import { checkClusterWriteReadOnly } from "./readonly-guard";

/**
 * The question before a write to a cluster. A write the read-only guard refuses anyway
 * (read-only cluster, or one the app does not know) is refused here, before the question:
 * asking first and refusing after the Confirm click made the person agree to nothing.
 * The execution boundary still checks every call; this only moves the answer earlier.
 */
export async function confirmClusterWrite(
  clusterId: string | null | undefined,
  action: DestructiveAction,
  message: string,
  title?: string,
): Promise<boolean> {
  const guard = checkClusterWriteReadOnly(clusterId, action);
  if (guard.blocked) {
    toast.error(guard.reason ?? "This cluster is read-only. The write was not run.");
    return false;
  }
  return confirmAction(message, title);
}
