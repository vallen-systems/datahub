import { describe, expect, test, vi, beforeEach } from "vitest";
import { createBaseApp } from "#http/factory.ts";
import { AUTH_HEADER, createTestToken, SILENT_LOGGER } from "#http/test-utils/index.ts";
import type { DatabaseName } from "#types.ts";
import { createDevRoute, type DevPort } from "./dev.ts";

const DATABASE = "plant-a" as DatabaseName;
const TOKEN = createTestToken(["database:write", "database:reset"], [DATABASE]);

const mockStorage: DevPort = {
  resolveToken: vi.fn<DevPort["resolveToken"]>(),
  deleteData: vi.fn<DevPort["deleteData"]>(),
  resetDatabase: vi.fn<DevPort["resetDatabase"]>(),
};

const app = createBaseApp(SILENT_LOGGER).route("/", createDevRoute(mockStorage));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(mockStorage.resolveToken).mockResolvedValue(TOKEN);
});

describe("DELETE /timeseriesdata", () => {
  test("deletes data", async () => {
    const res = await app.request("/timeseriesdata", {
      method: "DELETE",
      headers: AUTH_HEADER,
    });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(mockStorage.deleteData).toHaveBeenCalledWith(DATABASE);
  });
});

describe("GET /recreate", () => {
  test("resets source and returns message", async () => {
    const res = await app.request("/recreate", { headers: AUTH_HEADER });
    expect(res.status).toBe(200);
    expect(mockStorage.resetDatabase).toHaveBeenCalledWith(DATABASE);
  });
});

// These handlers hand their database straight to destructive storage calls, so that the mount
// asks for "database:reset" is worth pinning here. What the checks then enforce is the middleware's
// own test.
describe("database:reset permission", () => {
  test.each([
    ["DELETE", "/timeseriesdata"],
    ["GET", "/recreate"],
  ])("%s %s returns 403 for a write-only key", async (method, path) => {
    vi.mocked(mockStorage.resolveToken).mockResolvedValue(
      createTestToken(["database:write"], [DATABASE]),
    );
    const res = await app.request(path, { method, headers: AUTH_HEADER });
    expect(res.status).toBe(403);
    expect(mockStorage.deleteData).not.toHaveBeenCalled();
    expect(mockStorage.resetDatabase).not.toHaveBeenCalled();
  });
});
