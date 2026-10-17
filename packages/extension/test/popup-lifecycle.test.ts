import { describe, expect, it, vi } from "vitest";
import { POPUP_LIFECYCLE_PORT, openPopupLifecyclePort } from "../src/lib/popup-lifecycle.js";

/**
 * popup 生命周期端口（ADR-0003「关弹窗即清」）popup 侧边界单测：boot 以
 * 约定名字建连（SW 侧按名过滤，字面量两侧共用一份常量、单测钉死）；
 * connect 抛错静默——清批信号的缺失无额外损害（批次只在内存，SW 死亡
 * 同样清空）。
 */
describe("openPopupLifecyclePort", () => {
  it("以约定名字建立生命周期端口（与 SW 侧按名过滤共用同一常量）", () => {
    const connect = vi.fn(() => ({}));
    (chrome.runtime as unknown as { connect: typeof connect }).connect = connect;

    openPopupLifecyclePort();

    expect(connect).toHaveBeenCalledWith({ name: POPUP_LIFECYCLE_PORT });
    // 名字跨 popup/SW 两个上下文生效，改名必须两侧同步——字面量在此钉死
    expect(POPUP_LIFECYCLE_PORT).toBe("popup-lifecycle");
  });

  it("connect 抛错（扩展上下文失效等）静默吞掉，不打断 popup boot", () => {
    (chrome.runtime as unknown as { connect: () => never }).connect = () => {
      throw new Error("Extension context invalidated");
    };

    expect(() => openPopupLifecyclePort()).not.toThrow();
  });
});
