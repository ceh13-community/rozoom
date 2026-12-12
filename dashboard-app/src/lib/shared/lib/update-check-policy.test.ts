import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriAvailableMock = vi.hoisted(() => vi.fn(() => true));
const invokeMock = vi.hoisted(() => vi.fn<(cmd: string) => Promise<unknown>>());

vi.mock("./tauri-runtime", () => ({
  isTauriAvailable: tauriAvailableMock,
  safeAppLog: vi.fn(async () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import {
  isAutoUpdateCheckOn,
  readAdminUpdateSwitch,
  setAutoUpdateCheck,
} from "./update-check-policy";

describe("update check policy", () => {
  beforeEach(() => {
    localStorage.clear();
    tauriAvailableMock.mockReturnValue(true);
    invokeMock.mockReset();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("checks automatically until the person turns it off, and remembers the choice", () => {
    expect(isAutoUpdateCheckOn()).toBe(true);
    setAutoUpdateCheck(false);
    expect(isAutoUpdateCheckOn()).toBe(false);
    setAutoUpdateCheck(true);
    expect(isAutoUpdateCheckOn()).toBe(true);
  });

  it("asks the app whether the administrator turned checks off", async () => {
    invokeMock.mockResolvedValue(true);
    expect(await readAdminUpdateSwitch()).toBe("off");
    expect(invokeMock).toHaveBeenCalledWith("update_check_disabled_by_admin");

    invokeMock.mockResolvedValue(false);
    expect(await readAdminUpdateSwitch()).toBe("on");
  });

  it("reports an unreadable administrator switch as its own state", async () => {
    invokeMock.mockRejectedValue(new Error("not allowed by ACL"));
    expect(await readAdminUpdateSwitch()).toBe("unreadable");
  });

  it("has no administrator setting outside the desktop app", async () => {
    tauriAvailableMock.mockReturnValue(false);
    expect(await readAdminUpdateSwitch()).toBe("on");
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
