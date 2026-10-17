/**
 * chrome.storage.local 共享网关单测：get 单键收窄 / set·remove 透传 /
 * default 工厂在测试环境（setup.ts 有 chrome.storage.local mock）选 chrome 网关。
 * 规则本体在 src/lib/storage-local.ts（settings.ts 与 error-log.ts 委托）。
 */
import { describe, expect, it, vi } from "vitest";
import {
  chromeStorageLocal,
  defaultStorageLocal,
} from "../src/lib/storage-local.js";

/** 覆写测试环境的 chrome.storage.local（vitest 按文件隔离，不外溢）。 */
function stubChromeStorageLocal(storage: {
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
}): void {
  (global.chrome as { storage: { local: unknown } }).storage.local = storage;
}

describe("chromeStorageLocal（chrome.storage.local 网关）", () => {
  it("get：整表应答收窄为单键取值；键缺失（空表）→ undefined", async () => {
    const local = {
      get: vi.fn(async () => ({ foo: { a: 1 } })),
      set: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
    };
    stubChromeStorageLocal(local);

    await expect(chromeStorageLocal.get("foo")).resolves.toEqual({ a: 1 });
    await expect(chromeStorageLocal.get("missing")).resolves.toBeUndefined();
    expect(local.get).toHaveBeenCalledWith("foo");
  });

  it("set / remove：原样透传 chrome.storage.local", async () => {
    const local = {
      get: vi.fn(async () => ({})),
      set: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
    };
    stubChromeStorageLocal(local);

    await chromeStorageLocal.set({ errorLog: [] });
    await chromeStorageLocal.remove("errorLog");

    expect(local.set).toHaveBeenCalledWith({ errorLog: [] });
    expect(local.remove).toHaveBeenCalledWith("errorLog");
  });
});

describe("defaultStorageLocal（工厂）", () => {
  it("测试环境（chrome.storage.local 在场）返回 chrome 网关单例", () => {
    expect(defaultStorageLocal()).toBe(chromeStorageLocal);
  });
});
