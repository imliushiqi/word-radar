/**
 * 推送相关 UI 的可见性 / 可用性规则（issue #35 重做返工锁定 + Retry 双源
 * 判定）：popup.ts 是 DOM 胶水层无法单测，语义锁在单测里
 * （test/status-visibility.test.ts）。
 */
import type { PushStatus } from "./messages.js";

/** D 状态行互斥：确认卡可见时中性（info）状态行隐藏——采集/确认流程以
 *  确认卡为主反馈；但 error 态豁免，始终可见——确认失败时卡片仍开着，
 *  错误不能被互斥吞掉（旧版可见，重做曾引入回归）。 */
export function isStatusLineVisible(
  confirmOpen: boolean,
  tone: string | undefined,
): boolean {
  return !confirmOpen || tone === "error";
}

/** Retry 按钮的显隐 / 禁用输出（updateRetryVisibility 的判定规则）。 */
export interface RetryButtonState {
  hidden: boolean;
  disabled: boolean;
}

/**
 * Retry 可见性（用户报告「全推完仍显示 Retry」的修复）：判定源是【词库
 * 待推池】而非 SW 轮次快照——Retry 的动作语义就是「把词库待推池再推一轮」，
 * 池空即无可重试（含全部成功的 completed 轮与空轮，用户报
 * 「Push completed 0 失败 0 待推」时按钮仍渲染、还撑出滚动条）。
 * 池里有词则一律显示（completed 后失败保留词 / 真网 401 逃逸词的兜底入口，
 * e2e badge 用例靠它；PushStatus.total 是本轮快照量、看不到池，不能用）。
 * 池计数未到达（null）时保守按 total>0 显示（避免 boot 闪隐）；
 * running 恒显示（禁用）。
 */
export function retryButtonState(
  status: PushStatus,
  poolPending: number | null,
): RetryButtonState {
  const poolHasWords = poolPending === null ? status.total > 0 : poolPending > 0;
  return {
    hidden: status.phase !== "running" && !poolHasWords,
    disabled: status.phase === "running",
  };
}
