/**
 * 推送相关 UI 规则单测：状态行可见性（D 互斥的 error 豁免，issue #35 重做
 * 返工锁定）+ Retry 按钮双源判定（用户报告「全推完仍显示 Retry」的修复）。
 * 规则本体在 src/lib/status-visibility.ts（纯函数，popup.ts 消费）。
 */
import { describe, expect, it } from "vitest";
import {
  isStatusLineVisible,
  retryButtonState,
} from "../src/lib/status-visibility.js";
import type { PushStatus } from "../src/lib/messages.js";

/** 构造最小合法 PushStatus（updateRetryVisibility 只消费 phase / total）。 */
function makeStatus(phase: PushStatus["phase"], total = 0): PushStatus {
  return {
    phase,
    total,
    processed: 0,
    succeeded: 0,
    existing: 0,
    failed: 0,
    pending: 0,
  };
}

describe("status line visibility (D 互斥的 error 豁免)", () => {
  it("确认卡收起：状态行恒可见（info / error / 未标记 tone）", () => {
    expect(isStatusLineVisible(false, undefined)).toBe(true);
    expect(isStatusLineVisible(false, "info")).toBe(true);
    expect(isStatusLineVisible(false, "error")).toBe(true);
  });

  it("确认卡可见：info 隐藏（互斥），error 豁免始终可见", () => {
    expect(isStatusLineVisible(true, undefined)).toBe(false);
    expect(isStatusLineVisible(true, "info")).toBe(false);
    expect(isStatusLineVisible(true, "error")).toBe(true);
  });
});

describe("retryButtonState（双源判定：词库待推池优先于轮次快照）", () => {
  it("池计数已到达：池空即隐藏（completed / idle / paused 同），running 恒显示且禁用", () => {
    expect(retryButtonState(makeStatus("completed", 5), 0)).toEqual({
      hidden: true,
      disabled: false,
    });
    expect(retryButtonState(makeStatus("idle"), 0)).toEqual({
      hidden: true,
      disabled: false,
    });
    expect(retryButtonState(makeStatus("paused", 3), 0)).toEqual({
      hidden: true,
      disabled: false,
    });
    // running：池空仍显示（进行中反馈），但禁用
    expect(retryButtonState(makeStatus("running", 5), 0)).toEqual({
      hidden: false,
      disabled: true,
    });
  });

  it("池里有词：一律显示（completed 后失败保留词 / 逃逸词的兜底入口）", () => {
    expect(retryButtonState(makeStatus("completed", 0), 2)).toEqual({
      hidden: false,
      disabled: false,
    });
    // total 是本轮快照量、看不到池：total=0 但池里有词仍显示
    expect(retryButtonState(makeStatus("completed"), 1)).toEqual({
      hidden: false,
      disabled: false,
    });
  });

  it("池计数未到达（null）：保守按 total>0 显示，避免 boot 闪隐", () => {
    expect(retryButtonState(makeStatus("completed", 5), null)).toEqual({
      hidden: false,
      disabled: false,
    });
    expect(retryButtonState(makeStatus("completed", 0), null)).toEqual({
      hidden: true,
      disabled: false,
    });
  });
});
