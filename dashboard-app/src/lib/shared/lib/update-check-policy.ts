import { isTauriAvailable, safeAppLog } from "./tauri-runtime";

/**
 * Two switches for the update check, which is the only request the app sends on its own
 * at start (a release manifest on GitHub).
 * - The person: "Check for updates automatically" in Settings. Off stops the launch
 *   check; Help > Check for Updates still asks when clicked.
 * - The administrator: the environment variable below, read by the app process. Set, it
 *   stops both the launch check and Help > Check for Updates, whatever the setting says,
 *   so a machine can be kept at zero outgoing connections without asking each person.
 */
export const ADMIN_UPDATE_SWITCH = "ROZOOM_DISABLE_UPDATE_CHECK";

const AUTO_CHECK_KEY = "rozoom.auto_update_check";

export function isAutoUpdateCheckOn(): boolean {
  try {
    return globalThis.localStorage.getItem(AUTO_CHECK_KEY) !== "off";
  } catch {
    return true; // no storage in this runtime: the default
  }
}

export function setAutoUpdateCheck(on: boolean): void {
  try {
    if (on) globalThis.localStorage.removeItem(AUTO_CHECK_KEY);
    else globalThis.localStorage.setItem(AUTO_CHECK_KEY, "off");
  } catch {
    // no storage: the choice lasts until the window closes
  }
}

/**
 * The administrator switch: "off" (variable set), "on" (not set) or "unreadable" (the app
 * could not ask). Unreadable is treated like off, because the switch exists to keep a
 * machine silent and a check that should not have run cannot be taken back; but it is
 * reported as its own state, so the person sees a defect to report, not an admin decision.
 */
export type AdminUpdateSwitch = "off" | "on" | "unreadable";

export const UNREADABLE_SWITCH_TEXT =
  "ROZOOM could not read the update switch, so it did not check for updates. Please report this.";

export async function readAdminUpdateSwitch(): Promise<AdminUpdateSwitch> {
  if (!isTauriAvailable()) return "on";
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke<boolean>("update_check_disabled_by_admin")) ? "off" : "on";
  } catch (error) {
    await safeAppLog(
      "warn",
      `[updater] could not read ${ADMIN_UPDATE_SWITCH}, update check skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
    return "unreadable";
  }
}
