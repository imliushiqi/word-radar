/**
 * chrome.storage.local 的共享网关：settings.ts 与 error-log.ts 的两份
 * chrome.* 直调网关曾逐行同构（get 单键取值 / set 整体写入 / remove 删键），
 * 收成一份，chrome.storage.local 直调在本扩展内单点持有。键名常量与公开
 * 导出（SettingsStorage / ErrorLogStorage 及各自 chrome/default 工厂）仍归
 * 各业务模块，这里只提供可注入的最小实现与兜底。
 */

/** chrome.storage.local 的最小可注入面（get 应答收窄为单键取值）。 */
export interface StorageLocal {
  get(key: string): Promise<unknown>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export const chromeStorageLocal: StorageLocal = {
  get(key: string): Promise<unknown> {
    return chrome.storage.local
      .get(key)
      .then((items) => (items as Record<string, unknown>)[key]);
  },
  set(items: Record<string, unknown>): Promise<void> {
    return chrome.storage.local.set(items);
  },
  remove(key: string): Promise<void> {
    return chrome.storage.local.remove(key);
  },
};

/** 测试等无 chrome 环境下的兜底（读写丢弃，永不出错）。 */
const fallbackStorageLocal: StorageLocal = {
  get: async () => undefined,
  set: async () => undefined,
  remove: async () => undefined,
};

export function defaultStorageLocal(): StorageLocal {
  return typeof chrome !== "undefined" && chrome.storage?.local
    ? chromeStorageLocal
    : fallbackStorageLocal;
}
