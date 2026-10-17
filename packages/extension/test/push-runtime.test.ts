import { describe, expect, it, vi } from "vitest";
import {
  createPushRuntime,
  type PushRuntimeDeps,
} from "../src/lib/push-runtime.js";
import { BADGE_COLOR_ERROR, BADGE_COLOR_OK } from "../src/lib/action-badge.js";
import { BbdcAuthError } from "../src/lib/bbdc-client.js";
import type { ActionBadge } from "../src/lib/action-badge.js";
import type { ErrorLogger } from "../src/lib/error-log.js";
import type { PushCoordinator } from "../src/lib/push-coordinator.js";
import type { WordEntry } from "@word-radar/core";

const entry = (lemma: string): WordEntry => ({ lemma, flags: 0 });

/**
 * push-runtime 直测（架构审查 B1 的新 seam）：原 background-listener 的
 * swKeepAliveSleep（模块级 lastKeepalive 可变状态）只能 e2e 覆盖，收进
 * 工厂闭包后时钟/睡眠/心跳可注入，keepalive 与 badge/错误落盘接线可单测。
 */

function fakeClient(overrides: Partial<PushRuntimeDeps["client"]> = {}): PushRuntimeDeps["client"] {
  return {
    checkLogin: vi.fn(async () => ({ loggedIn: true, resultCode: 200 })),
    checkExisting: vi.fn(async () => ({ exists: false })),
    lookupDefinition: vi.fn(async () => null),
    addWord: vi.fn(async () => undefined),
    ...overrides,
  };
}

function fakeRepository(pool: WordEntry[] = [entry("a"), entry("b"), entry("c")]) {
  return {
    listPending: vi.fn(async () => pool),
    markPushed: vi.fn(async () => ({ total: 1, pending: 0 })),
  };
}

function fakeBadge(): ActionBadge & { set: ReturnType<typeof vi.fn> } {
  return { set: vi.fn(async () => undefined) };
}

function fakeLogger(): ErrorLogger & { log: ReturnType<typeof vi.fn> } {
  return { log: vi.fn() };
}

/** 全注入依赖（心跳恒有、时钟/睡眠可按用例覆写），coordinator 由工厂自建。 */
function runtimeDeps(
  overrides: Partial<PushRuntimeDeps> & {
    pool?: WordEntry[];
    client?: PushRuntimeDeps["client"];
  } = {},
) {
  const now = overrides.now ?? vi.fn(() => 0);
  const sleep = overrides.sleep ?? vi.fn(async () => undefined);
  const heartbeat =
    overrides.heartbeat ?? (vi.fn(async () => undefined) as unknown as () => Promise<unknown>);
  const badge = overrides.actionBadge ?? fakeBadge();
  const errorLogger = overrides.errorLogger ?? fakeLogger();
  const runtime = createPushRuntime({
    client: overrides.client ?? fakeClient(),
    repository: fakeRepository(overrides.pool),
    actionBadge: badge,
    errorLogger,
    hasPendingBatch: overrides.hasPendingBatch ?? (() => false),
    now,
    sleep,
    heartbeat,
  });
  return { runtime, now, sleep, heartbeat, badge, errorLogger };
}

describe("createPushRuntime keepalive（原 swKeepAliveSleep 语义，状态入闭包）", () => {
  it("推送期间距上次心跳超过间隔 → 调一次扩展 API 心跳后照常睡眠", async () => {
    // 3 个词 → 轮内 2 次词间 sleep：第一次 now=0（不超间隔，无心跳），
    // 第二次 now=30s（超过 20s 间隔，心跳一次）
    const now = vi.fn().mockReturnValueOnce(0).mockReturnValue(30_000);
    const { runtime, heartbeat, sleep } = runtimeDeps({ now });

    await runtime.coordinator.start();

    expect(heartbeat).toHaveBeenCalledTimes(1);
    // 心跳不吞掉 sleep 语义：词间 400ms 节奏照常落在底层睡眠上
    expect(sleep).toHaveBeenCalledWith(400);
  });

  it("间隔未超 → 不心跳（也不推进记账）；环境无心跳 API（null）→ 照常睡眠", async () => {
    const now = vi.fn(() => 0); // 恒 0：与初始记账差 0，永不超间隔
    const { runtime, heartbeat, sleep } = runtimeDeps({ now });
    await runtime.coordinator.start();
    expect(heartbeat).not.toHaveBeenCalled();
    expect(sleep).toHaveBeenCalled();

    // 心跳不可用（非扩展环境）：不心跳、不影响睡眠；记账不推进，
    // 每次睡眠都重新探测（3 词 2 次词间睡眠 = 2 次探测）
    const unavailable = runtimeDeps({
      now: vi.fn(() => 999_999),
      heartbeat: vi.fn(() => null),
    });
    await unavailable.runtime.coordinator.start();
    expect(unavailable.heartbeat).toHaveBeenCalledTimes(2);
    expect(unavailable.sleep).toHaveBeenCalled();
  });

  it("心跳失败（reject）不影响 sleep 语义；轮结束后不再有心跳（记账停）", async () => {
    const heartbeat = vi.fn(async () => {
      throw new Error("platform info boom");
    });
    const now = vi.fn(() => 30_000);
    const { runtime, sleep } = runtimeDeps({ now, heartbeat });

    const final = await runtime.coordinator.start();
    expect(final.phase).toBe("completed");
    expect(sleep).toHaveBeenCalled(); // 心跳 reject 未阻断词间节奏

    const beatsAfterRound = heartbeat.mock.calls.length;
    runtime.renderBadge();
    runtime.renderBadge();
    expect(heartbeat.mock.calls.length).toBe(beatsAfterRound); // 收尾后心跳停
  });
});

describe("createPushRuntime badge 接线（issue #23 进度 + issue #26 解耦）", () => {
  it("推送进行中 onProgress 驱动 x/y 数字进度；完成落 ✓（绿）回执", async () => {
    const { runtime, badge } = runtimeDeps({
      pool: [entry("a"), entry("b")],
      sleep: vi.fn(async () => undefined),
    });

    await runtime.coordinator.start();

    const texts = badge.set.mock.calls.map((call) => call[0]);
    expect(texts.some((t) => /^\d+\/2$/.test(String(t)))).toBe(true);
    expect(badge.set).toHaveBeenLastCalledWith("✓", BADGE_COLOR_OK);
  });

  it("登录失效暂停 → onError 落盘（stage=push-pause）+ badge \"!\"（红）", async () => {
    const client = fakeClient({
      checkExisting: vi.fn(async () => {
        throw new BbdcAuthError("401", { kind: "http", status: 401 });
      }),
    });
    const { runtime, badge, errorLogger } = runtimeDeps({
      pool: [entry("a")],
      client,
    });

    const final = await runtime.coordinator.start();

    expect(final.phase).toBe("paused");
    expect(errorLogger.log).toHaveBeenCalledTimes(1);
    expect(errorLogger.log.mock.calls[0]?.[0]).toMatchObject({ stage: "push-pause" });
    expect(badge.set).toHaveBeenLastCalledWith("!", BADGE_COLOR_ERROR);
  });

  it("renderBadge 直调：待确认批次驻留时 idle 也出 \"?\" 提示（批次探针接线）", () => {
    const badge = fakeBadge();
    const runtime = createPushRuntime({
      client: fakeClient(),
      repository: fakeRepository([]),
      actionBadge: badge,
      errorLogger: fakeLogger(),
      hasPendingBatch: () => true,
    });

    runtime.renderBadge();

    expect(badge.set).toHaveBeenLastCalledWith("?", "#888888");
  });
});

describe("createPushRuntime 依赖注入（单测 seam）", () => {
  it("注入现成 coordinator 时原样返回，不再自建（badge 走注入者的 getStatus）", () => {
    const injected = {
      getStatus: vi.fn(() => ({
        phase: "running" as const,
        total: 5,
        processed: 2,
        succeeded: 1,
        existing: 1,
        failed: 0,
        pending: 3,
      })),
    } as unknown as PushCoordinator;
    const badge = fakeBadge();
    const repository = fakeRepository([]);
    createPushRuntime({
      client: fakeClient(),
      repository,
      actionBadge: badge,
      errorLogger: fakeLogger(),
      hasPendingBatch: () => false,
      coordinator: injected,
    }).renderBadge();

    expect(injected.getStatus).toHaveBeenCalledTimes(1);
    expect(badge.set).toHaveBeenLastCalledWith("2/5", "#4285f4");
    // 注入路径不查池（仓储归注入的 coordinator 管）
    expect(repository.listPending).not.toHaveBeenCalled();
  });
});
