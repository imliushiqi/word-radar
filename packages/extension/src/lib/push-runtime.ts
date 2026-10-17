/**
 * 推送轮的 SW 侧运行时（issue #54 架构审查 B1）：PushCoordinator 的装配
 * （客户端/仓储注入、badge 进度、错误落盘）与 MV3 SW keepalive 心跳收进
 * 这一个工厂——background-listener 退化为纯消息路由，不再自带模块级
 * keepalive 可变状态。心跳记账（lastKeepalive）收进工厂闭包，时钟/睡眠/
 * 心跳可注入：原 swKeepAliveSleep 从「只能 e2e 覆盖」变成可单测 seam。
 */
import type { PushCoordinatorOptions } from "./push-coordinator.js";
import { PushCoordinator } from "./push-coordinator.js";
import { composeBadge, type ActionBadge } from "./action-badge.js";
import type { ErrorLogEvent, ErrorLogger } from "./error-log.js";

/** 客户端最小面（结构化借自 PushCoordinator 选项，不引 bbdc-client）。 */
export type PushRuntimeClient = PushCoordinatorOptions["client"];

/** 推送轮消费的仓储最小面（同上，与 BackgroundRepository 结构相容）。 */
export type PushRuntimeRepository = PushCoordinatorOptions["repository"];

export interface PushRuntimeDeps {
  client: PushRuntimeClient;
  repository: PushRuntimeRepository;
  /** badge 写入网关（生产传 chromeActionBadge）。 */
  actionBadge: ActionBadge;
  /** 错误日志（issue #25）：推送失败/登录失效暂停写入环形缓冲。 */
  errorLogger: ErrorLogger;
  /** 待确认批次驻留探针：badge 优先级合成的第二输入（? 压过 ✓）。 */
  hasPendingBatch: () => boolean;
  /** 注入现成 coordinator（单测 seam）；缺省按其余依赖构造（带 keepalive）。 */
  coordinator?: PushCoordinator;
  /** 心跳节流时钟（缺省 Date.now）。 */
  now?: () => number;
  /** 心跳之后的底层睡眠（缺省 setTimeout）。 */
  sleep?: (milliseconds: number) => Promise<void>;
  /**
   * 重置 MV3 SW idle 计时器的扩展 API 调用；返回 null 表示环境不可用
   * （非扩展环境），该次不心跳也不记账。缺省 chrome.runtime.getPlatformInfo。
   */
  heartbeat?: () => Promise<unknown> | null;
}

export interface PushRuntime {
  /** 推送编排器（单轮生命周期 + BUSY 补轮，见 push-coordinator）。 */
  coordinator: PushCoordinator;
  /**
   * badge 单一写入口：按优先级合成并写入（composeBadge：推送 x/y > 暂停 !
   * > 待确认 ? > 完成 ✓）；写失败不阻塞消息处理（SW 重启后 chrome.action
   * 短暂不可用等）。
   */
  renderBadge(): void;
}

/** MV3 SW idle 计时器 30s，心跳按 20s 节奏留余量（原 background-listener 常量随迁）。 */
const KEEPALIVE_INTERVAL = 20_000;

export function createPushRuntime(deps: PushRuntimeDeps): PushRuntime {
  const now = deps.now ?? Date.now;
  const baseSleep = deps.sleep ?? defaultSleep;
  const heartbeat = deps.heartbeat ?? defaultHeartbeat;
  // 心跳记账（原模块级 lastKeepalive 迁入闭包）：纯 fetch 循环不会重置
  // MV3 SW 的 30s idle 计时器，长词表推送到一半 SW 会被静默杀掉——距上次
  // 心跳超过间隔时穿插一次扩展 API 调用即可重置。
  let lastKeepalive = 0;

  /** 带扩展 API 心跳的 sleep（原 swKeepAliveSleep，状态收进本工厂闭包）。 */
  const keepAliveSleep = async (milliseconds: number): Promise<void> => {
    if (now() - lastKeepalive > KEEPALIVE_INTERVAL) {
      const beat = heartbeat();
      if (beat !== null) {
        lastKeepalive = now();
        try {
          await beat;
        } catch {
          // 心跳失败不影响 sleep 语义
        }
      }
    }
    await baseSleep(milliseconds);
  };

  /** 按优先级合成并写入 badge（推送 x/y > 暂停/完成回执 > 待确认 ?）。 */
  const renderBadge = (): void => {
    const spec = composeBadge({
      push: coordinator.getStatus(),
      hasPendingBatch: deps.hasPendingBatch(),
    });
    void (spec ? deps.actionBadge.set(spec.text, spec.color) : deps.actionBadge.set(null))
      .catch(() => undefined);
  };

  const coordinator =
    deps.coordinator ??
    new PushCoordinator({
      client: deps.client,
      repository: deps.repository,
      sleep: keepAliveSleep,
      // badge 进度（issue #23）：每词进度事件驱动 x/y 数字进度。
      onProgress: () => renderBadge(),
      // 错误日志（issue #25）：推送失败/登录失效暂停写入环形缓冲。
      onError: (event: ErrorLogEvent) => deps.errorLogger.log(event),
    });

  return { coordinator, renderBadge };
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** 非扩展环境（单测/纯 Node）无心跳 API：返回 null，该次不心跳也不记账。 */
function defaultHeartbeat(): Promise<unknown> | null {
  const runtimeApi = (
    globalThis as { chrome?: { runtime?: { getPlatformInfo?: () => Promise<unknown> } } }
  ).chrome?.runtime;
  if (!runtimeApi?.getPlatformInfo) return null;
  return runtimeApi.getPlatformInfo();
}
