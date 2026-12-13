import { beforeEach, describe, expect, it, vi } from "vitest";

const mockInvoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }));

import { probeHttpStatus } from "./http-probe";

describe("probeHttpStatus", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it("asks the app for the status of one URL and kind", async () => {
    mockInvoke.mockResolvedValue(403);
    await expect(probeHttpStatus("https://s3.example/b/?list-type=2", "s3")).resolves.toEqual({
      status: 403,
      error: null,
    });
    expect(mockInvoke).toHaveBeenCalledWith("http_head_status", {
      url: "https://s3.example/b/?list-type=2",
      kind: "s3",
    });
  });

  it("returns the reason when there was no HTTP answer", async () => {
    // Tauri rejects a command that returned Err with the error string itself.
    mockInvoke.mockImplementation(async () => {
      throw "No response before the time limit";
    });
    const result = await probeHttpStatus("https://git.example/r/info/refs", "git");
    expect(result).toEqual({ status: null, error: "No response before the time limit" });
  });
});
