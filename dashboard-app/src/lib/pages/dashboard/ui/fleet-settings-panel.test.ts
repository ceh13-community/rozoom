import { fireEvent, render } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FleetSettingsPanel from "./fleet-settings-panel.svelte";
import {
  clearDashboardRuntimeControlPlane,
  getDashboardDataProfile,
  getDashboardRuntimeControlPlane,
  setDashboardDataProfile,
} from "$shared/lib/dashboard-data-profile.svelte";
import { isAutoUpdateCheckOn } from "$shared/lib/update-check-policy";

const adminSwitchMock = vi.hoisted(() =>
  vi.fn<() => Promise<"off" | "on" | "unreadable">>(async () => "on"),
);

vi.mock("$shared/lib/update-check-policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("$shared/lib/update-check-policy")>()),
  readAdminUpdateSwitch: adminSwitchMock,
}));

describe("fleet-settings-panel", () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearDashboardRuntimeControlPlane();
    setDashboardDataProfile("balanced");
    adminSwitchMock.mockReset().mockResolvedValue("on");
  });

  it("turns the automatic update check off and keeps the choice", async () => {
    const { getByLabelText, unmount } = render(FleetSettingsPanel);
    const toggle = getByLabelText("Check for updates automatically") as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    await fireEvent.click(toggle);
    expect(isAutoUpdateCheckOn()).toBe(false);
    unmount();

    const again = render(FleetSettingsPanel);
    expect(
      (again.getByLabelText("Check for updates automatically") as HTMLInputElement).checked,
    ).toBe(false);
  });

  it("says the switch could not be read, without blaming the administrator", async () => {
    adminSwitchMock.mockResolvedValue("unreadable");
    const { getByLabelText, findByText, queryByText } = render(FleetSettingsPanel);
    await findByText(/could not read the update switch/);
    expect(queryByText(/by its administrator/)).toBeNull();
    const toggle = getByLabelText("Check for updates automatically") as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
  });

  it("shows the check as off and locked when the administrator turned it off", async () => {
    adminSwitchMock.mockResolvedValue("off");
    const { getByLabelText, findByText } = render(FleetSettingsPanel);
    await findByText(/Turned off on this computer by its administrator/);
    const toggle = getByLabelText("Check for updates automatically") as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
  });

  it("updates the shared profile and persisted global runtime overrides", async () => {
    const { getByLabelText, getByRole, getByText } = render(FleetSettingsPanel);

    await fireEvent.change(getByLabelText("Dashboard profile"), {
      currentTarget: { value: "fleet" },
      target: { value: "fleet" },
    });

    const warmInput = getByLabelText("Max warm clusters") as HTMLInputElement;
    warmInput.value = "5";
    await fireEvent.blur(warmInput);

    const refreshInput = getByLabelText("Max concurrent cluster refreshes") as HTMLInputElement;
    refreshInput.value = "2";
    await fireEvent.blur(refreshInput);

    const diagnosticsInput = getByLabelText("Max concurrent diagnostics") as HTMLInputElement;
    diagnosticsInput.value = "1";
    await fireEvent.blur(diagnosticsInput);

    await fireEvent.change(getByLabelText("Global metrics reads policy"), {
      currentTarget: { value: "reuse_only" },
      target: { value: "reuse_only" },
    });
    await fireEvent.change(getByLabelText("Global capability discovery mode"), {
      currentTarget: { value: "lazy" },
      target: { value: "lazy" },
    });

    const metricsCheckbox = getByLabelText("Global metrics") as HTMLInputElement;
    await fireEvent.click(metricsCheckbox);

    expect(getDashboardDataProfile().id).toBe("fleet");
    expect(getDashboardRuntimeControlPlane()).toEqual(
      expect.objectContaining({
        maxWarmClusters: 5,
        maxConcurrentClusterRefreshes: 2,
        maxConcurrentDiagnostics: 1,
        metricsReadPolicy: "reuse_only",
        capabilityDiscoveryMode: "lazy",
        metricsEnabled: true,
      }),
    );
    expect(
      getByText("Global overrides are active on top of the shared profile."),
    ).toBeInTheDocument();

    await fireEvent.click(getByRole("button", { name: "Reset global overrides" }));
    expect(getDashboardRuntimeControlPlane()).toEqual({});
  });

  // The privacy notice promised the ID and its hash would be visible so a
  // user can quote the hash in a deletion request.
  it("shows the install ID and the hash PostHog stores, with copy buttons", async () => {
    window.localStorage.setItem("rozoom.install_id", "11111111-2222-4333-8444-555555555555");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const { getByTestId, getByLabelText, findByText } = render(FleetSettingsPanel);

    expect(getByTestId("install-id").textContent).toBe("11111111-2222-4333-8444-555555555555");
    // SHA-256 of the raw id, the same value wau-c reports as distinct_id.
    const expectedHash = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode("11111111-2222-4333-8444-555555555555"),
        ),
      ),
    )
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    expect((await findByText(expectedHash)).textContent).toBe(expectedHash);

    await fireEvent.click(getByLabelText("Copy install hash"));
    expect(writeText).toHaveBeenCalledWith(expectedHash);
    await fireEvent.click(getByLabelText("Copy install ID"));
    expect(writeText).toHaveBeenLastCalledWith("11111111-2222-4333-8444-555555555555");
  });

  it("creates no install id and shows no identity rows when none exists yet", () => {
    const { queryByTestId } = render(FleetSettingsPanel);

    expect(queryByTestId("install-identity")).toBeNull();
    expect(window.localStorage.getItem("rozoom.install_id")).toBeNull();
  });

  it("shows the rows regardless of consent, so a user who opted out can still quote the hash", async () => {
    window.localStorage.setItem("rozoom.install_id", "22222222-2222-4222-8222-222222222222");
    window.localStorage.setItem("rozoom.telemetry_consent", "denied");

    const { getByTestId } = render(FleetSettingsPanel);

    expect(getByTestId("install-id").textContent).toBe("22222222-2222-4222-8222-222222222222");
  });

  it("says Copy failed when the clipboard rejects", async () => {
    window.localStorage.setItem("rozoom.install_id", "33333333-3333-4333-8333-333333333333");
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const { getByLabelText, findByText } = render(FleetSettingsPanel);

    await fireEvent.click(getByLabelText("Copy install ID"));
    expect(await findByText("Copy failed")).toBeInTheDocument();
  });

  it("says unavailable instead of computing forever when hashing fails", async () => {
    window.localStorage.setItem("rozoom.install_id", "44444444-4444-4444-8444-444444444444");
    const digest = vi
      .spyOn(crypto.subtle, "digest")
      .mockRejectedValueOnce(new Error("no webcrypto"));

    const { findByText, getByLabelText } = render(FleetSettingsPanel);

    expect(await findByText("unavailable")).toBeInTheDocument();
    expect(getByLabelText("Copy install hash")).toBeDisabled();
    digest.mockRestore();
  });
});
