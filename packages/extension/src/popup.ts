/**
 * Popup 入口：点工具栏图标只打开弹窗、不采集（issue #39 v1.1-T2 采集入口
 * 显式化——采集时机归还用户）；对当前页的采集由弹窗内「采集当前页」按钮
 * 显式触发。触发后展示确认页
 * 「本次共计采集 N 个单词，其中新词 M 个」（新词 = 与本地词库的 lemma diff，
 * 零网络请求）。点「确认推送」→ SW 把待确认批次合并入词库并触发一轮推送
 * 全部待推；点「取消」或关闭弹窗 → 什么都不发生（批次只在内存，不持久化）。
 * 确认即推送是唯一路径，无自动推送开关（issue #22）。
 * 打开 popup 时的登录检查成功后，popup 显式发 TRIGGER_PUSH 触发一轮存量待推
 * 恢复——那是允许的恢复路径，不与「唯一路径」冲突（CHECK_LOGIN 本身是纯查询，
 * 副作用已在 SW 侧拔除，见 docs/spec.md 扩展行为）。
 *
 * chrome.* 调用收在边界模块里：
 * - active-tab.ts：popup → content（COLLECT_WORDS / 应答）+ 新标签页打开
 * - sw-channel.ts：popup → service worker（GET_COUNTS / CHECK_LOGIN /
 *   EXPORT_CSV / IMPORT_CSV / UPLOAD_FILE / CONFIRM_COLLECTED / DISCARD_COLLECTED）
 * - popup-lifecycle.ts：popup → service worker 生命周期端口（ADR-0003「关弹窗
 *   即清」，boot 建连、断连即 SW 清待确认批次）
 * - i18n.ts：chrome.i18n（applyStaticI18n 静态回填 + t/t1/t2/t3/t4 动态文案）
 * 本地文件操作收在 csv-file.ts（下载 / 文件选择 / 拖放文件批读取，可注入；
 * 上传为多选，issue #38：一次上传的全部文件整批 = 一次采集，html/xml 经
 * html-text.ts 在 popup 侧预处理为纯文本）。
 * 拖放文件树收集与上传闸门（白名单过滤 + 双上限）收在 drop-files.ts
 * （issue #41 v1.1-T4：画布成为唯一上传入口，删除「上传文件」按钮）。
 * 画布粘贴（issue #42 v1.1-T5）：第三种输入手势——粘贴文件与拖放同管线
 * （UPLOAD_FILE），粘贴文本直进提取管线（UPLOAD_TEXT，无文件名/后缀概念）。
 * 上传编排状态机（防重入同步前置 / 覆盖闸门 / 覆盖确认条）收在
 * lib/upload-coordinator.ts（issue #54）：手势监听器只做同步摘取原料 +
 * dispatch，状态机转换单测钉死。
 * 上传侧人类可读格式化（字节换算 / 收录摘要）与导出文件名收在
 * lib/upload-format.ts、lib/export-file-name.ts（纯函数，单测钉死）。
 *
 * 词库读写 + HTTP 调用 全部发生在 service worker；popup 不直连 IndexedDB、不发 HTTP。
 *
 * i18n 静态文本国际化（issue #30）：通过 data-i18n 属性标记静态文本元素，
 * 在 popup 启动时用 chrome.i18n.getMessage() 回填，并动态设置 <html lang>。
 *
 * UI/UX 重做（issue #35）：锁定布局 + 6 项交互增量——
 * A 条件可见（retry-push 按 phase/pending 显隐）、B 焦点管理（确认卡聚焦
 * confirm-push + Esc 取消）、C 布局防抖（confirm/tools 走 grid-template-rows
 * 过渡）、D 状态行互斥（confirm 可见时隐藏 info 态 status，error 豁免始终
 * 可见——语义锁在 lib/status-visibility.ts + 单测）、E 数字微反馈（计数变化
 * 闪品牌色）、F 完成收束（completed 定格 100%，下一次 collect 复位）。
 * 视觉 token 全在 popup.css。
 */
// 版本号走 version 子路径：barrel 入口首行 import compromise（~362 kB），
// popup 只取 CORE_VERSION 不能让 NLP 库进 bundle（popup-bundle.test 守护）
import { CORE_VERSION } from "@word-radar/core/version";
import { chromeTabsGateway, openBbdcHome, requestCollection } from "./lib/active-tab.js";
import { createConfirmCard, type ConfirmCardSnapshot } from "./lib/confirm-card.js";
import { isRevealOpen, setRevealOpen } from "./lib/reveal.js";
import {
  chromeSwChannel,
  type BatchOutcome,
} from "./lib/sw-channel.js";
import { browserCsvFileGateway } from "./lib/csv-file.js";
import { exportFileName } from "./lib/export-file-name.js";
import { formatErrorLog, readErrorLog } from "./lib/error-log.js";
import {
  getIntakeFilterSettings,
  setIntakeFilterSetting,
  type IntakeFilterSettings,
} from "./lib/settings.js";
import {
  collectDroppedFiles,
  collectFilesFromHandles,
  filterUploadFiles,
} from "./lib/drop-files.js";
import { UPLOAD_LIMITS, formatSuffixList } from "./lib/messages.js";
import type {
  ConfirmError,
  ExportCsvError,
  ImportCsvError,
  UploadError,
} from "./lib/messages.js";
import { isStatusLineVisible, retryButtonState } from "./lib/status-visibility.js";
import {
  formatUploadBytes,
  renderUploadSummary,
  type UploadSummaryTexts,
} from "./lib/upload-format.js";
import { createUploadCoordinator } from "./lib/upload-coordinator.js";
import { openPopupLifecyclePort } from "./lib/popup-lifecycle.js";
import { consumeOpenReason, chromeOpenReasonSession } from "./lib/open-reason.js";
import type { PushStatus } from "./lib/messages.js";
import { applyStaticI18n, t, t1, t2, t3, t4 } from "./lib/i18n.js";

const BBDC_HOME_URL = "https://bbdc.cn/";

// i18n 静态回填（issue #30）：[data-i18n] 元素文本 + <html lang>，实现与
// chrome.i18n 直调全部收在 lib/i18n.ts 的 applyStaticI18n（边界模块约定）。
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => applyStaticI18n(document));
} else {
  applyStaticI18n(document);
}

const totalEl = document.querySelector<HTMLElement>('[data-testid="total"]');
const pendingEl = document.querySelector<HTMLElement>('[data-testid="pending"]');
const pushedEl = document.querySelector<HTMLElement>('[data-testid="pushed"]');
const statusEl = document.querySelector<HTMLElement>('[data-testid="status"]');
const versionEl = document.querySelector<HTMLElement>('[data-testid="version"]');
const collectButton = document.querySelector<HTMLButtonElement>(
  '[data-testid="collect"]',
);
const loginStatusEl = document.querySelector<HTMLElement>(
  '[data-testid="login-status"]',
);
const checkLoginButton = document.querySelector<HTMLButtonElement>(
  '[data-testid="check-login"]',
);
const openBbdcButton = document.querySelector<HTMLButtonElement>(
  '[data-testid="open-bbdc"]',
);
const retryPushButton = document.querySelector<HTMLButtonElement>('[data-testid="retry-push"]');
const pushStatusEl = document.querySelector<HTMLElement>('[data-testid="push-status"]');
const pushSucceededEl = document.querySelector<HTMLElement>('[data-testid="push-succeeded"]');
const pushExistingEl = document.querySelector<HTMLElement>('[data-testid="push-existing"]');
const pushFailedEl = document.querySelector<HTMLElement>('[data-testid="push-failed"]');
const pushProgressEl = document.querySelector<HTMLElement>('[data-testid="push-progress"]');
const pushProgressFillEl = document.querySelector<HTMLElement>('[data-testid="push-progress-fill"]');
const emptyHintEl = document.querySelector<HTMLElement>('[data-testid="empty-hint"]');
const exportCsvButton = document.querySelector<HTMLButtonElement>('[data-testid="export-csv"]');
const importCsvButton = document.querySelector<HTMLButtonElement>('[data-testid="import-csv"]');
const uploadCanvas = document.querySelector<HTMLElement>('[data-testid="upload-canvas"]');
// 「选择文件夹」次级入口（bug A）：showDirectoryPicker 目录 picker（见下）
const uploadPickDirButton = document.querySelector<HTMLButtonElement>('[data-testid="upload-pick-dir"]');
const syncStatusEl = document.querySelector<HTMLElement>('[data-testid="sync-status"]');
const exportLogButton = document.querySelector<HTMLButtonElement>('[data-testid="export-log"]');
const confirmSection = document.querySelector<HTMLElement>('[data-testid="confirm-section"]');
const confirmSummaryEl = document.querySelector<HTMLElement>('[data-testid="confirm-summary"]');
// 上传 meta（替换提示/收录摘要，code-review P1）：确认卡展开期间状态行 info
// 态被 D 互斥隐藏，meta 移入卡内呈现
const confirmMetaEl = document.querySelector<HTMLElement>('[data-testid="confirm-meta"]');
// 已过滤 N 个（issue #43）：>0 时随确认卡呈现，=0/缺省隐藏
const confirmFilteredEl = document.querySelector<HTMLElement>('[data-testid="confirm-filtered"]');
const confirmPushButton = document.querySelector<HTMLButtonElement>('[data-testid="confirm-push"]');
const cancelCollectButton = document.querySelector<HTMLButtonElement>('[data-testid="cancel-collect"]');
const toolsToggleButton = document.querySelector<HTMLButtonElement>('[data-testid="tools-toggle"]');
const toolsPanel = document.querySelector<HTMLElement>('[data-testid="tools-panel"]');
const toolsChevron = document.querySelector<HTMLElement>('[data-testid="tools-chevron"]');
// 覆盖确认条（code-review P0）：window.confirm 在扩展 action popup 中不显示
// 且恒 false、popup 直接被关——覆盖询问改为画布下方内联确认条
const overwriteAskEl = document.querySelector<HTMLElement>('[data-testid="overwrite-ask"]');
const overwriteAcceptButton = document.querySelector<HTMLButtonElement>('[data-testid="overwrite-accept"]');
const overwriteDismissButton = document.querySelector<HTMLButtonElement>('[data-testid="overwrite-dismiss"]');
// 收词过滤开关（issue #43）：工具抽屉「设置」组的两个 checkbox，boot 回填、
// change 写回（storage 键即 data-testid 语义）
const filterAbbreviationsInput = document.querySelector<HTMLInputElement>('[data-testid="filter-abbreviations"]');
const filterContractionsInput = document.querySelector<HTMLInputElement>('[data-testid="filter-contractions"]');

if (versionEl) {
  versionEl.textContent = `core ${CORE_VERSION}`;
}

// 推送进度条的可访问名称：data-i18n 只回填文本，属性须启动时设置
if (pushProgressEl) {
  pushProgressEl.setAttribute("aria-label", t("pushProgress"));
}

// ── 显隐防抖（C）：grid-template-rows 过渡；开合工具在 lib/reveal.ts ──

// ── 状态行互斥（D）+ 空态提示 ──────────────────────────────────────────

let lastKnownTotal: number | null = null;

function updateStatusVisibility(): void {
  if (statusEl) {
    // D 互斥 + error 豁免（返工锁定）：卡片开着只藏中性状态，错误始终可见
    statusEl.hidden = !isStatusLineVisible(isRevealOpen(confirmSection), statusEl.dataset.tone);
  }
}

function updateEmptyHint(): void {
  if (emptyHintEl) {
    emptyHintEl.hidden = !(lastKnownTotal === 0 && !isRevealOpen(confirmSection));
  }
}

/** 状态行统一写入口：tone 区分中性 / 错误（错误态 danger 深红文字，见 popup.css）。
 *  statusEl 的 tone 变化即时重算互斥可见性（error 豁免在卡片可见时生效）。 */
function renderStatusLine(
  el: HTMLElement | null,
  text: string,
  tone: "info" | "error" = "info",
): void {
  if (!el) return;
  el.textContent = text;
  el.dataset.tone = tone;
  if (el === statusEl) updateStatusVisibility();
}

// ── 计数渲染：null → 骨架脉冲；值变化 → 品牌色一闪（E，初始 null→值 不闪）──

let prevTotal: number | null = null;
let prevPending: number | null = null;
let prevPushed: number | null = null;

function flashCountValue(el: HTMLElement): void {
  el.classList.remove("flash");
  void el.offsetWidth; // 强制 reflow：连续变化时重启动画
  el.classList.add("flash");
}

function renderCountValue(el: HTMLElement | null, next: number | null, prev: number | null): void {
  if (!el) return;
  if (next === null) {
    el.textContent = "";
    el.classList.add("is-skeleton");
    return;
  }
  el.classList.remove("is-skeleton");
  el.textContent = String(next);
  if (prev !== null && prev !== next) flashCountValue(el);
}

function renderCounts(total: number | null, pending: number | null): void {
  // 已推送 = 词库总词数 - 待推（推送在 SW 逐词 markPushed，待推递减 → 已推送递增）
  const pushed = total === null || pending === null ? null : Math.max(0, total - pending);
  renderCountValue(totalEl, total, prevTotal);
  renderCountValue(pendingEl, pending, prevPending);
  renderCountValue(pushedEl, pushed, prevPushed);
  prevTotal = total;
  prevPending = pending;
  prevPushed = pushed;
  // 词库待推池是 Retry 可见性的判定源（updateRetryVisibility 注释），counts
  // 可能晚于 push 状态渲染到达——到达即重评，避免「全推完仍显示 Retry」驻留
  lastPoolPending = pending;
  updateRetryVisibility(lastPushStatus);
  lastKnownTotal = total;
  updateEmptyHint();
}

// 数字微反馈收尾：动画结束摘掉类（animationName 过滤，避免误清骨架脉冲）
for (const el of [totalEl, pendingEl, pushedEl]) {
  el?.addEventListener("animationend", (event) => {
    if ((event as AnimationEvent).animationName === "wr-count-flash") {
      el.classList.remove("flash");
    }
  });
}

type LoginState = "unknown" | "logged-in" | "logged-out";

function renderLogin(state: LoginState): void {
  if (!loginStatusEl) return;
  loginStatusEl.dataset.state = state;
  // unknown = 加载中：骨架脉冲（无文本、无状态点）
  if (state === "unknown") {
    loginStatusEl.textContent = "";
    loginStatusEl.classList.add("is-skeleton");
    return;
  }
  loginStatusEl.classList.remove("is-skeleton");
  loginStatusEl.textContent =
    state === "logged-in" ? t("statusLoggedIn") : t("statusLoggedOut");
  if (openBbdcButton) {
    openBbdcButton.hidden = state !== "logged-out";
  }
}

// ── 推送状态渲染：文本 + 进度条（F：completed 定格 100%）+ retry 条件可见（A）──

function clamp01(ratio: number): number {
  return Math.min(1, Math.max(0, ratio));
}

function renderPushProgress(phase: PushStatus["phase"], processed: number, total: number): void {
  if (!pushProgressEl) return;
  pushProgressEl.dataset.phase = phase;
  // completed 定格 100%；running/paused 按 processed/total；idle 归零
  const ratio = phase === "completed" ? 1 : total > 0 ? clamp01(processed / total) : 0;
  if (pushProgressFillEl) {
    pushProgressFillEl.style.transform = `scaleX(${ratio})`;
  }
  pushProgressEl.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
}

/** F 完成收束的复位侧：下一次 collect() 开始新周期时进度条归零。 */
function resetPushProgress(): void {
  if (pushProgressEl) {
    pushProgressEl.dataset.phase = "idle";
    pushProgressEl.setAttribute("aria-valuenow", "0");
  }
  if (pushProgressFillEl) {
    pushProgressFillEl.style.transform = "scaleX(0)";
  }
}

/**
 * Retry 可见性的双源状态（用户报告「全推完仍显示 Retry」的修复）：
 * - lastPushStatus：SW PushStatus（renderPushStatus 写入）
 * - lastPoolPending：词库待推池计数（renderCounts 写入；null=尚未到达）
 * 两路异步渲染，任一路到达都经 updateRetryVisibility 重评（晚到的一方
 * 触发收敛），避免「轮次渲染早于计数到达」的状态驻留。
 * 判定规则本体在 lib/status-visibility.ts 的 retryButtonState（可单测）。
 */
let lastPushStatus: PushStatus | null = null;
let lastPoolPending: number | null = null;

function updateRetryVisibility(status: PushStatus | null): void {
  if (!retryPushButton || !status) return;
  const state = retryButtonState(status, lastPoolPending);
  retryPushButton.hidden = state.hidden;
  retryPushButton.disabled = state.disabled;
}

function renderPushStatus(status: PushStatus): void {
  const label = status.phase === "running"
    ? t3("pushRunning", status.processed, status.total, status.pending)
    : status.phase === "paused"
      ? status.error
        ? t1("pushPausedWithError", status.error)
        : t("pushPaused")
      : status.phase === "completed"
        ? t("pushCompleted")
        : t("pushIdle");
  if (pushStatusEl) pushStatusEl.textContent = label;
  if (pushStatusEl) pushStatusEl.dataset.phase = status.phase;
  renderPushProgress(status.phase, status.processed, status.total);
  if (pushSucceededEl) pushSucceededEl.textContent = String(status.succeeded);
  if (pushExistingEl) pushExistingEl.textContent = String(status.existing);
  if (pushFailedEl) {
    pushFailedEl.textContent = String(status.failed);
    // failed > 0 时数值转 danger（纯视觉类切换，语义在 popup.css）
    pushFailedEl.classList.toggle("is-failed", status.failed > 0);
  }
  if (retryPushButton) {
    lastPushStatus = status;
    updateRetryVisibility(status);
  }
}

async function refreshPushStatus(): Promise<void> {
  const status = await chromeSwChannel.getPushStatus();
  if (status) {
    renderPushStatus(status);
    // 任何一次刷新发现 running 就自启轮询：boot 时轮询会因 phase=idle 自行
    // 停止，之后手动 retry-push / 采集触发的自动推送必须重新拉起，否则
    // 推送状态永久冻结在最后一次渲染（e2e 发现的产品 bug）。
    if (status.phase === "running") startPushStatusPolling();
  }
}

async function requestRetryPush(): Promise<void> {
  if (retryPushButton) retryPushButton.disabled = true;
  try {
    await chromeSwChannel.retryPush();
    await refreshPushStatus();
  } finally {
    // 恢复可用性交给 phase 语义：running 仍禁用（A），其余放行
    if (retryPushButton) {
      retryPushButton.disabled = pushStatusEl?.dataset.phase === "running";
    }
  }
}

// ── 错误码类型化渲染（架构审查 C）──────────────────────────────────────
// SW 应答失败分支的错误码查表出完整本地化文案，原始码不再漏到界面；
// 自由文本插值只留给带 detail 的真错误（CSV 行号 / 非法后缀文件名）。
// Record 键 = 错误码全量：新增码漏配文案即编译错误（与 messages.ts 的码
// 清单、locale 单测三处互锁）。

const CONFIRM_ERROR_TEXTS: Record<ConfirmError, string> = {
  "no-pending-batch": t("errorNoPendingBatch"),
  "confirm-failed": t("errorConfirmFailed"),
  "confirm-unavailable": t("errorConfirmUnavailable"),
};

const EXPORT_ERROR_TEXTS: Record<ExportCsvError, string> = {
  "export-failed": t("errorExportFailed"),
  "export-unavailable": t("errorExportUnavailable"),
};

const IMPORT_ERROR_TEXTS: Record<ImportCsvError, string> = {
  "import-failed": t("errorImportFailed"),
  "import-unavailable": t("errorImportUnavailable"),
};

const UPLOAD_ERROR_TEXTS: Record<Exclude<UploadError, "upload-bad-suffix">, string> = {
  "upload-failed": t("errorUploadFailed"),
  "empty-upload-batch": t("errorEmptyUploadBatch"),
  "empty-upload-text": t("errorEmptyUploadText"),
  "upload-unavailable": t("errorUploadUnavailable"),
};

/** 导入 outcome 的失败文案：带 detail 的解析失败（文件名 + 行号）走既有插值。 */
function importErrorText(failure: { error: string; detail?: string }): string {
  if (failure.detail !== undefined) return t1("importFailed", failure.detail);
  return IMPORT_ERROR_TEXTS[failure.error as ImportCsvError] ?? t("errorImportUnavailable");
}

/** 上传 outcome 的失败文案：唯一带 detail 的码是非法后缀（文件名插进既有文案，后缀清单与 SW 同源）。 */
function uploadErrorText(failure: { error: string; detail?: string }): string {
  if (failure.error === "upload-bad-suffix") {
    return t2("errorOnlyTextFiles", failure.detail ?? "", formatSuffixList());
  }
  return UPLOAD_ERROR_TEXTS[failure.error as Exclude<UploadError, "upload-bad-suffix">]
    ?? t("errorUploadUnavailable");
}

function renderSyncStatus(text: string): void {
  renderStatusLine(syncStatusEl, text);
}

/** 导出文件名：word-radar-YYYYMMDD-HHmm.csv（本地时区；规则在 lib/export-file-name.ts）。 */
function csvExportFileName(now: Date = new Date()): string {
  return exportFileName("csv", now);
}

/** 导出日志文件名：word-radar-YYYYMMDD-HHmm.log（本地时区，issue #25）。 */
function logExportFileName(now: Date = new Date()): string {
  return exportFileName("log", now);
}

/** T11 导出：向 SW 要 CSV 文本，交给文件网关触发浏览器下载。 */
async function exportCsv(): Promise<void> {
  if (exportCsvButton) exportCsvButton.disabled = true;
  renderSyncStatus(t("exporting"));
  try {
    const outcome = await chromeSwChannel.exportCsv();
    if (outcome.ok) {
      browserCsvFileGateway.download(csvExportFileName(), outcome.csv);
      renderSyncStatus(t("exportCsvSuccess"));
    } else {
      renderStatusLine(syncStatusEl, EXPORT_ERROR_TEXTS[outcome.error], "error");
    }
  } finally {
    if (exportCsvButton) exportCsvButton.disabled = false;
  }
}

/**
 * 导出日志（issue #25）：读 storage.local 环形缓冲的错误日志 → 可读文本下载。
 * 直读 storage.local（扩展自身存储，无需消息转发、零新权限）。
 */
async function exportLog(): Promise<void> {
  if (exportLogButton) exportLogButton.disabled = true;
  renderSyncStatus(t("exporting"));
  try {
    // 直读 storage.local 收在 error-log 模块的默认网关（popup 不再自取 storage）
    const records = await readErrorLog();
    if (records.length === 0) {
      renderSyncStatus(t("noErrorLogs"));
      return;
    }
    browserCsvFileGateway.download(logExportFileName(), formatErrorLog(records));
    renderSyncStatus(t1("exportedLogCount", records.length));
  } catch {
    renderStatusLine(syncStatusEl, t("exportLogFailed"), "error");
  } finally {
    if (exportLogButton) exportLogButton.disabled = false;
  }
}

/**
 * T11 导入（review S-3 改走确认闸门）：文件网关读本地 CSV → SW 解析并
 * 驻留待确认批次（坏文件零写入）→ 确认页展示「本次共计导入 N 个单词，
 * 其中新词 M 个」。确认 = 合并入库 + 一轮推送（同采集）；取消丢弃批次。
 */
async function importCsvFromFile(): Promise<void> {
  const picked = await browserCsvFileGateway.pickCsvText();
  if (!picked) return; // 用户取消：静默
  if (importCsvButton) importCsvButton.disabled = true;
  renderSyncStatus(t1("importingFile", picked.name));
  try {
    const outcome = await chromeSwChannel.importCsv(picked.text, picked.name);
    // 批次已驻留 SW 内存：展示确认页（措辞用「导入」，计数语义与采集一致；
    // 收拢在 renderBatchOutcome）
    renderBatchOutcome(outcome, "sourceImport", {
      errorLine: (failure) =>
        renderStatusLine(syncStatusEl, importErrorText(failure), "error"),
    });
    if (outcome.ok) renderSyncStatus(t1("importParsedPending", picked.name));
  } finally {
    if (importCsvButton) importCsvButton.disabled = false;
  }
}


/**
 * 上传采集（issue #24；#38 改多文件；#41 v1.1-T4 画布化；#54 编排状态机
 * module 化）：五种输入手势（画布点击 / Enter、拖放、粘贴文件 / 文本、
 * 选目录）以「已摘取的原料」统一 dispatch 进 upload-coordinator（防重入
 * 同步前置 → 覆盖闸门 → 管线），文件类原料在此汇入同一条闸门管线：
 * File[] → filterUploadFiles（白名单过滤 + 双上限整批校验）→ 摘要反馈
 * → readUploadFiles（读取 + html/xml 预处理）→ SW 合并提取（整批 =
 * 一次采集）→ 驻留待确认批次 → 确认卡。点击路径不再绕过白名单/双上限。
 * 覆盖语义（决议 A5）：驻留批来源 upload → 静默替换（确认卡内提示「已替换」）；
 * 来源 collect/import → 内联确认条询问（window.confirm 在 action popup 不可用），
 * 拒绝即丢弃本次输入。
 */


/**
 * 确认卡生命周期（issue #54 Wave E）：快照记账与渲染收进 lib/confirm-card.ts
 * （render / hide / 失败恢复 / 消费清空，#22 语义随迁可单测）。popup 只保留
 * 全局联动（D 状态行互斥、空态提示）与事件接线；reveal 开合工具在
 * lib/reveal.ts（与 toolsPanel 同一出口）。
 */
const confirmCard = createConfirmCard(
  {
    section: confirmSection,
    summary: confirmSummaryEl,
    filtered: confirmFilteredEl,
    meta: confirmMetaEl,
    pushButton: confirmPushButton,
    focusReturnTarget: collectButton,
  },
  {
    source: (key) => t(key),
    summary: (source, total, newCount) => t3("confirmSummary", source, total, newCount),
    filtered: (count) => t1("confirmFiltered", count),
  },
  {
    onRendered: () => {
      updateStatusVisibility(); // D 状态行互斥
      updateEmptyHint();
    },
    onHidden: () => {
      updateStatusVisibility(); // D：卡片收起后恢复状态行
      updateEmptyHint();
    },
  },
);

/**
 * 批次 outcome 的公共尾段（issue #54 任务 E 收拢）：collect /
 * importCsvFromFile / runUploadBatch 三处的「outcome.ok ? 确认卡渲染 :
 * 错误状态行」合成一份。保留真实差异：meta（上传路径的替换提示 · 收录
 * 摘要）、errorLine（各路径文案与目标状态行不同；入参为失败分支形状，
 * 文案由调用方渲染——架构审查 C 的类型化查表在各路径自己的适配器里）、
 * onFailure（upload 失败先 restoreFromSnapshot 恢复被收起的确认卡——SW 整批
 * 拒绝时旧批次仍驻留内存，不恢复就成孤儿（code-review #22）；collect/import
 * 失败时确认卡本就开着，无恢复动作，缺省即无）。成功侧的后续状态行
 * （pendingConfirm / importParsedPending）留在各调用点。
 *
 * 入参取三通道 outcome 的结构化超集（BatchOutcome 的码 union 收宽为
 * string）：collect 的失败侧是 content/active-tab 层产出的**已本地化文案**
 * （errorNoActiveTab 等），不是错误码——细节差异由各调用点的 errorLine 消化。
 */
type BatchOutcomeLike =
  | { ok: true; total: number; newCount: number; filteredCount?: number }
  | { ok: false; error: string; detail?: string };

function renderBatchOutcome(
  outcome: BatchOutcomeLike,
  sourceKey: ConfirmCardSnapshot["sourceKey"],
  opts: {
    /** 卡内 meta（上传路径：替换提示与收录摘要以「·」并置）。 */
    meta?: string;
    /** 失败侧错误状态行（入参为失败分支：错误码或已本地化文案 + 可选 detail）。 */
    errorLine(failure: { error: string; detail?: string }): void;
    /** 失败侧前置动作（upload：恢复确认卡）。 */
    onFailure?: () => void;
  },
): void {
  if (outcome.ok) {
    // 批次已驻留 SW 内存：确认卡即成功反馈
    confirmCard.render({
      sourceKey,
      total: outcome.total,
      newCount: outcome.newCount,
      meta: opts.meta,
      filteredCount: outcome.filteredCount,
    });
  } else {
    opts.onFailure?.();
    opts.errorLine(outcome);
  }
}

// ── 上传编排状态机（issue #54）：三态生命周期收进 lib/upload-coordinator.ts ──
// 五手势入口（画布点击 / Enter、拖放、粘贴文件 / 文本、选目录）统一
// dispatch「已摘取的原料」；防重入同步前置（TOCTOU，50613bc）、覆盖闸门
// （决议 A5 / Wave D 查 SW 会话内驻留真相——ADR-0003 后批次不跨弹窗存活，
// 查询只在 popup 存活期内有意义：无驻留批放行、upload 批静默替换、
// collect/import 批拦下弹内联确认条）、确认条 accept / dismiss / Esc 语义
// 全部归 coordinator（单测钉死）；上传管线本体（白名单 / 双上限 / 读取 /
// SW 合并）与反馈留在 popup。dragDepth 拖放高亮计数是纯视图状态，留在画布
// 监听器。
const uploadCoordinator = createUploadCoordinator(
  {
    overwriteAsk: overwriteAskEl,
    acceptButton: overwriteAcceptButton,
    focusReturnTarget: uploadCanvas,
  },
  {
    resolveGateSource: () => chromeSwChannel.getBatchState(),
    processFiles: processUploadFiles,
    processText: (text, replacing) =>
      // 文本通道（issue #42 决议 A3）：与文件通道共用 runUploadBatch 尾段
      //（code-review #20）——批次驻留与来源都在 SW（pendingBatch module），
      //后续覆盖判定查真相（getBatchState），与拖放/点选一致
      runUploadBatch(
        () => chromeSwChannel.uploadText(text),
        t("uploadCollectingPasted"),
        { replaced: replacing, summary: null },
      ),
    onUnexpectedError: () =>
      renderStatusLine(statusEl, t("uploadUnexpectedError"), "error"),
  },
);

overwriteAcceptButton?.addEventListener("click", () => {
  uploadCoordinator.acceptPending();
});

overwriteDismissButton?.addEventListener("click", () => {
  uploadCoordinator.dismissPending(); // 丢弃本次输入：什么都不发生
});

// Esc 丢弃（同确认卡 Esc=取消的先例）：accept 落焦时 Esc 落到本监听器
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && overwriteAskEl && !overwriteAskEl.hidden) {
    event.preventDefault();
    uploadCoordinator.dismissPending();
  }
});

/** 收录摘要的 i18n 适配层：文案规则在 lib/upload-format.ts（texts 注入，同 confirm-card 先例）。 */
const uploadSummaryTexts: UploadSummaryTexts = {
  files: (acceptedCount) => t1("uploadSummaryFiles", acceptedCount),
  ignoredNoSuffix: () => t("uploadIgnoredNoSuffix"),
  ignored: (acceptedCount, ignoredCount, categories) =>
    t3("uploadSummaryIgnored", acceptedCount, ignoredCount, categories),
};

/**
 * 上传批的公共尾段（code-review #20 参数化：文件通道与粘贴文本通道共用一
 * 份成功/失败尾部）：收卡 → 进行中状态行 → send() 发送 → 成功出确认卡
 * （替换提示 / 收录摘要挂卡内 meta——状态行 info 态在卡片展开期间被 D 互斥
 * 隐藏，两段都在时以「·」并置）/ 失败恢复确认卡 + 错误状态行（收拢在
 * renderBatchOutcome）。
 */
async function runUploadBatch(
  send: () => Promise<BatchOutcome>,
  collectingStatus: string,
  meta: { replaced: boolean; summary: string | null },
): Promise<void> {
  confirmCard.hide();
  renderStatusLine(statusEl, collectingStatus);
  const outcome = await send();
  renderBatchOutcome(outcome, "sourceUpload", {
    meta:
      [meta.replaced ? t("uploadReplacedBatch") : null, meta.summary]
        .filter(Boolean)
        .join(" · ") || undefined,
    // 失败恢复确认卡（code-review #22）：开头收卡已把卡片撤下，而 SW 整批
    // 拒绝时旧 pendingBatch 仍驻留内存——不恢复就成孤儿（无法确认/取消、
    // badge "?" 常驻）。用快照重渲染恢复是正确语义；若失败源于 sendMessage
    // 断连（批次实际已丢），恢复后的确认会得到 SW 的明确错误
    //（no-pending-batch），可接受边界。
    onFailure: () => confirmCard.restoreFromSnapshot(),
    errorLine: (failure) =>
      renderStatusLine(statusEl, uploadErrorText(failure), "error"),
  });
}

/**
 * File[] 闸门管线（三入口统一，issue #41 决议 A6/A7）：白名单过滤 + 双上限
 * 整批校验（超限 = 整批拒绝 + 明确反馈，绝不静默截断）+ 摘要 + accepted=0
 * 早退 + 读取 → runUploadBatch。点击 / 拖放 / 粘贴文件在此汇合，语义完全一致。
 * （formatUploadBytes / renderUploadSummary 收在 lib/upload-format.ts。）
 */
async function processUploadFiles(files: readonly File[], replacing: boolean): Promise<void> {
  const gate = filterUploadFiles(files, UPLOAD_LIMITS);
  if (gate.limitError) {
    // 整批拒绝：上限（常量，整 MB）与本批量（sweeper #27：B/KB/MB 如实换算）
    renderStatusLine(
      statusEl,
      t4(
        "uploadLimitExceeded",
        UPLOAD_LIMITS.maxFiles,
        UPLOAD_LIMITS.maxTotalBytes / (1024 * 1024),
        gate.limitError.count,
        formatUploadBytes(gate.limitError.bytes),
      ),
      "error",
    );
    return;
  }
  const summary = renderUploadSummary(
    gate.accepted.length,
    files.length - gate.accepted.length,
    gate.ignoredSuffixes,
    uploadSummaryTexts,
  );
  if (gate.accepted.length === 0) {
    // 过滤后一无所剩：只报摘要，不发消息、不出确认卡（三入口同语义）
    renderStatusLine(statusEl, summary);
    return;
  }
  const parts = await browserCsvFileGateway.readUploadFiles(gate.accepted);
  if (!parts) {
    // 读取失败（sweeper #25）：不再静默中止——与超限/摘要/SW 拒绝同为明确
    // 反馈，状态行停留旧文案会让用户以为上传仍在进行
    renderStatusLine(statusEl, t("uploadReadFailed"), "error");
    return;
  }
  await runUploadBatch(
    () => chromeSwChannel.uploadFile(parts),
    // 进行中状态行（issue #38）：单文件带文件名；多文件整批带文件数
    parts.length > 1
      ? t1("uploadCollectingFiles", parts.length)
      : t1("uploadCollectingFile", parts[0]?.name ?? ""),
    { replaced: replacing, summary },
  );
}

/**
 * 画布「选择文件夹」原料（bug A 定稿）：<input type=file> 天生不能选目录，
 * 文件夹点选走 File System Access 的 showDirectoryPicker（Chromium-only，
 * minimum_chrome_version 127 恒有）→ collectFilesFromHandles 递归出 File[]。
 * 用户取消（AbortError）/ 入口缺失防御 / 空目录收集为 0 都 resolve null
 * （静默，与点击取消 / 拖放 0 文件语义一致）；其余读取错误向上抛，交
 * coordinator 的顶层兜底出明确反馈。
 */
async function pickUploadDirectory(): Promise<readonly File[] | null> {
  let handle: FileSystemDirectoryHandle;
  try {
    const pick = window.showDirectoryPicker;
    if (typeof pick !== "function") return null; // 防御：入口按钮已在 boot 隐藏，此处兜底
    handle = await pick({ mode: "read" });
  } catch (error) {
    // 用户取消是正常流：AbortError 静默；其余错误交 coordinator 顶层兜底
    if ((error as DOMException)?.name === "AbortError") return null;
    throw error;
  }
  const files = await collectFilesFromHandles([handle]);
  return files.length === 0 ? null : files; // 空目录 / 全熔断：静默
}

async function refreshCounts(): Promise<void> {
  const counts = await chromeSwChannel.getCounts();
  if (counts) {
    renderCounts(counts.total, counts.pending);
  } else {
    renderCounts(null, null);
  }
}

async function refreshLogin(): Promise<void> {
  const { loggedIn } = await chromeSwChannel.checkLogin();
  renderLogin(loggedIn ? "logged-in" : "logged-out");
  // 登录恢复轮显式触发（B2：CHECK_LOGIN 已拔除副作用，改纯查询）：已登录
  // 才发；空池跳过等准入策略在 SW 侧 push-trigger。fire-and-forget——
  // SW 不可达静默，不阻塞登录态渲染。boot 与「检查登录」按钮共用本函数，
  // 与旧 SW 内联副作用的触发面一致。
  if (loggedIn) void chromeSwChannel.triggerPush();
}

async function checkLogin(): Promise<void> {
  if (loginStatusEl) {
    loginStatusEl.classList.remove("is-skeleton");
    loginStatusEl.textContent = t("checkingLogin");
  }
  if (checkLoginButton) checkLoginButton.disabled = true;
  try {
    await refreshLogin();
  } finally {
    if (checkLoginButton) checkLoginButton.disabled = false;
  }
}

async function collect(): Promise<void> {
  // 挂起的上传覆盖确认 = 隐式取消（sweeper #24）：新采集会替换 SW 驻留批并
  // 重渲卡片——确认条若继续挂起，用户稍后点「继续上传」覆盖的将是他未同意
  // 丢弃的新 collect 批。收条丢弃暂存原料；对新批的覆盖询问由下次输入重新触发。
  if (uploadCoordinator.hasPendingAsk()) uploadCoordinator.dismissPending();
  renderStatusLine(statusEl, t("statusCollecting"));
  if (collectButton) collectButton.disabled = true;
  confirmCard.hide();
  resetPushProgress(); // F：新采集周期收束上一轮的完成定格
  try {
    const outcome = await requestCollection(chromeTabsGateway);
    renderBatchOutcome(outcome, "sourceCollect", {
      // collect 的失败侧是 active-tab/content 层的已本地化文案（非错误码）
      errorLine: (failure) => renderStatusLine(statusEl, failure.error, "error"),
    });
    if (outcome.ok) {
      // 确认闸门：采集结果只在 SW 内存（待确认批次），此处仅展示预览
      renderStatusLine(statusEl, t("pendingConfirm"));
    }
  } finally {
    if (collectButton) collectButton.disabled = false;
  }
}

/** 确认推送：批次合并入词库 + 触发一轮推送全部待推，确认页过渡为推送进度。 */
async function confirmPush(): Promise<void> {
  if (confirmPushButton) confirmPushButton.disabled = true;
  if (cancelCollectButton) cancelCollectButton.disabled = true;
  try {
    const outcome = await chromeSwChannel.confirmCollected();
    if (outcome.ok) {
      // 批次已消费：驻留来源记忆与卡片快照一并清空（issue #41；code-review
      // #22——快照残留会让后续失败分支错误恢复已消费的旧卡）
      confirmCard.consume();
      renderCounts(outcome.counts.total, outcome.counts.pending);
      renderStatusLine(statusEl, t("confirmedPushStarted"));
      confirmCard.hide();
      // 确认即推送：拉起进度轮询（推送在 SW，popup 关闭不中断）
      await refreshPushStatus();
      startPushStatusPolling();
    } else {
      renderStatusLine(statusEl, CONFIRM_ERROR_TEXTS[outcome.error], "error");
    }
  } finally {
    if (confirmPushButton) confirmPushButton.disabled = false;
    if (cancelCollectButton) cancelCollectButton.disabled = false;
  }
}

/** 取消：丢弃待确认批次，什么都不发生（词库、推送状态不变）。 */
async function cancelCollect(): Promise<void> {
  await chromeSwChannel.discardCollected();
  // 批次已丢弃：驻留来源记忆与卡片快照一并清空（issue #41；code-review #22）
  confirmCard.consume();
  confirmCard.hide();
  renderStatusLine(statusEl, t("cancelled"));
}

collectButton?.addEventListener("click", () => {
  void collect();
});

confirmPushButton?.addEventListener("click", () => {
  void confirmPush();
});

cancelCollectButton?.addEventListener("click", () => {
  void cancelCollect();
});

// B 焦点管理：确认卡上 Esc 等同取消（卡片收起态 visibility:hidden，不会误触）
confirmSection?.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && isRevealOpen(confirmSection)) {
    event.preventDefault();
    void cancelCollect();
  }
});

checkLoginButton?.addEventListener("click", () => {
  void checkLogin();
});

openBbdcButton?.addEventListener("click", () => {
  // spec §扩展行为：「打开不背单词」指向 https://bbdc.cn/（不固化深层 login URL）。
  void openBbdcHome(chromeTabsGateway, BBDC_HOME_URL);
});

retryPushButton?.addEventListener("click", () => {
  void requestRetryPush();
});

exportCsvButton?.addEventListener("click", () => {
  void exportCsv();
});

importCsvButton?.addEventListener("click", () => {
  void importCsvFromFile();
});

// ── 上传画布（issue #41）：唯一上传入口 ─────────────────
// aria-label 启动时按 locale 回填（data-i18n 只回填文本，属性须手动设置，
// 同 pushProgress 的先例）；role="button" 的键盘激活走 Enter/Space。
if (uploadCanvas) {
  uploadCanvas.setAttribute("aria-label", t("uploadCanvasHint"));

  // 画布点击 / Enter/Space 键盘激活：原料尚未就绪（picker 在闸门放行后才
  // 打开），以 picker 形态 dispatch——取消（null）由 coordinator 静默处理。
  uploadCanvas.addEventListener("click", () => {
    uploadCoordinator.dispatch({
      kind: "picker",
      open: () => browserCsvFileGateway.pickUploadFiles(),
    });
  });

  uploadCanvas.addEventListener("keydown", (event) => {
    // 键盘事件源自画布内后代可交互元素（「选择文件夹」按钮）时直接放行：
    // preventDefault 会取消按钮的原生激活（合成 click 不再触发，目录路径
    // 死掉），还会把 Enter/Space 劫持成 picker 的多选【文件】选择器——
    // 按钮 click 上的 stopPropagation 只拦得住鼠标路径
    if (event.target !== uploadCanvas) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      uploadCoordinator.dispatch({
        kind: "picker",
        open: () => browserCsvFileGateway.pickUploadFiles(),
      });
    }
  });

  // dragenter/dragover preventDefault 才能成为放置目标；dragleave 以计数器
  // 对抗子元素间移动的抖动（进出子元素各触发一次 leave/enter）。
  let dragDepth = 0;
  const setDragging = (dragging: boolean): void => {
    uploadCanvas.dataset.dragging = String(dragging);
  };
  uploadCanvas.addEventListener("dragenter", (event) => {
    event.preventDefault();
    dragDepth += 1;
    setDragging(true);
  });
  uploadCanvas.addEventListener("dragover", (event) => {
    event.preventDefault();
  });
  uploadCanvas.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setDragging(false);
  });
  uploadCanvas.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    setDragging(false);
    if (!event.dataTransfer) return;
    // webkitGetAsEntry / dataTransfer.files 必须在监听器内同步摘取
    //（collectDroppedFiles 首行同步快照）：先起收集 promise，再以 drop
    // 形态交给 coordinator——防重入与覆盖闸门都在 coordinator，promise
    // 传入、await 放闸门之后；确认条 accept 是后续事件，届时 drag data
    // store 已释放，不能再等 accept 后才读 dataTransfer。
    const filesPromise = collectDroppedFiles(event.dataTransfer);
    uploadCoordinator.dispatch({ kind: "drop", files: filesPromise });
  });

  // 粘贴（issue #42）：监听挂 document 级——工具栏图标直开的 popup 焦点停在
  // <body>（boot 不动焦点，仅 openReason=upload 右键菜单路径聚焦画布），真实
  // ⌘V 的 paste target 是当前焦点元素、冒泡到 document，画布元素不在 body 的
  // 祖先链上，画布级监听对最常见的打开路径永不命中（先例：拖放的 document
  // 级兜底，见下方 dragover/drop）。paste 的 clipboardData 在事件处理让出事件
  // 循环后进入保护态（getData 返回空串），文本与文件清单必须在本监听器内
  // 同步摘下（同 drop 的 webkitGetAsEntry 必须同步调用的先例），再交给覆盖
  // 闸门 / 确认条流程。
  document.addEventListener("paste", (event) => {
    // popup 内可编辑元素聚焦时放行原生粘贴，不劫持成上传（同画布 keydown 的
    // target 守卫先例；当前 popup 无输入框，守卫为未来加入时兜底）
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("input, textarea, [contenteditable]")) return;
    event.preventDefault();
    const clipboard = event.clipboardData;
    const snapshot = {
      files: Array.from(clipboard?.files ?? []),
      text: (clipboard?.getData("text/plain") ?? "").trim(),
    };
    // 两者皆空：静默忽略（不进闸门，避免对空输入弹覆盖确认条）。
    // 粘贴目录技术不可行（OS 剪贴板不传目录内容）；文件夹不再靠拖放独占，
    // 改走画布内「选择文件夹」按钮（pickUploadDirectory），辅行只留
    // 粘贴引导。
    if (snapshot.files.length === 0 && !snapshot.text) return;
    // 文件 / 文本双通道分派：文件走白名单闸门管线，文本直进提取管线
    uploadCoordinator.dispatch(
      snapshot.files.length > 0
        ? { kind: "files", files: snapshot.files }
        : { kind: "text", text: snapshot.text },
    );
  });
}

// ── 画布「选择文件夹」入口（bug A 定稿）─────────────────
// TS 5.9 lib.dom 尚未收录 Window.showDirectoryPicker（File System Access，
// Chromium 86+；minimum_chrome_version 127 恒有），模块内局部 declare 兜底，
// 不引第三方类型包。
declare global {
  interface Window {
    showDirectoryPicker?(options?: {
      mode?: "read" | "readwrite";
    }): Promise<FileSystemDirectoryHandle>;
  }
}

if (uploadPickDirButton) {
  // showDirectoryPicker 缺失时隐藏入口（防御，理论上 127+ 恒有）
  if (typeof window.showDirectoryPicker !== "function") {
    uploadPickDirButton.hidden = true;
  } else {
    uploadPickDirButton.addEventListener("click", (event) => {
      // 按钮在画布内：画布自身的 click 会开多选文件选择器，冒泡会连开
      // 两条选择器——必须在此截断
      event.stopPropagation();
      uploadCoordinator.dispatch({ kind: "picker", open: pickUploadDirectory });
    });
  }
}

// 页面级拖放兜底（code-review P1）：文件拖偏画布、落到页面其它区域时，
// drop 的默认行为会让 popup 导航到 file:// URL（整页被文件内容替换、扩展
// 弹窗报废）。在 document 级拦掉 dragover / drop 的默认行为——画布内处理
// 不受影响（画布是 drop 目标，事件先在画布监听器走完同一 preventDefault，
// 这里只兜住画布之外的落点）。
document.addEventListener("dragover", (event) => {
  event.preventDefault();
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
});

exportLogButton?.addEventListener("click", () => {
  void exportLog();
});

// 工具抽屉：aria-expanded + ASCII 括号标记 [+]（收起）/[-]（展开）与面板 grid 过渡联动
toolsToggleButton?.addEventListener("click", () => {
  const open = !isRevealOpen(toolsPanel);
  setRevealOpen(toolsPanel, open);
  toolsToggleButton.setAttribute("aria-expanded", String(open));
  if (toolsChevron) toolsChevron.textContent = open ? "[-]" : "[+]";
});

// ── 收词过滤开关（issue #43）：工具抽屉「设置」组 ───────────────────────
// boot 读 storage 回填勾选态（HTML 侧 checked 缺省即开；键从未写过时读值
// 兜底 true，与展示一致）；change 逐键写回。读/写失败静默保持现状——开关
// 故障不反噬采集主流程。

function renderIntakeFilterSettings(settings: IntakeFilterSettings): void {
  if (filterAbbreviationsInput) {
    filterAbbreviationsInput.checked = settings.filterAbbreviations;
  }
  if (filterContractionsInput) {
    filterContractionsInput.checked = settings.filterContractions;
  }
}

function bindIntakeFilterInput(
  input: HTMLInputElement | null,
  key: "filterAbbreviations" | "filterContractions",
): void {
  input?.addEventListener("change", () => {
    void setIntakeFilterSetting(key, input.checked).catch(() => undefined);
  });
}

bindIntakeFilterInput(filterAbbreviationsInput, "filterAbbreviations");
bindIntakeFilterInput(filterContractionsInput, "filterContractions");
void getIntakeFilterSettings()
  .then(renderIntakeFilterSettings)
  .catch(() => undefined);

// 推送进行中每 ~500ms 拉一次状态，结束即停——但完成态不立即收摊：
// #57 补轮可观测窗口（~600ms）内可能有轮 B 排队（BUSY 期确认的新词），
// 若见到 completed 就停轮询，轮 B 会在弹窗视野外跑完、pending/计数停在
// 轮 A 的陈旧值。多观察几个 tick，期间回到 running 则恢复正常轮询，
// 持续稳定非 running 才停（3×500ms 覆盖 600ms 窗口 + 调度余量）。
let pushStatusTimer: number | undefined;
const PUSH_SETTLE_TICKS = 3;
function startPushStatusPolling(): void {
  if (pushStatusTimer !== undefined) return;
  let settleTicks = 0;
  const tick = async (): Promise<void> => {
    await refreshPushStatus();
    // 词库计数（待推/已推送）随 SW 的逐词 markPushed 实时变化，轮询期间同步刷新
    await refreshCounts();
    const phase = pushStatusEl?.dataset.phase;
    if (phase === "running") {
      settleTicks = 0;
      pushStatusTimer = window.setTimeout(tick, 500);
    } else if (settleTicks < PUSH_SETTLE_TICKS) {
      settleTicks += 1;
      pushStatusTimer = window.setTimeout(tick, 500);
    } else {
      pushStatusTimer = undefined;
    }
  };
  pushStatusTimer = window.setTimeout(tick, 0);
}

// popup 生命周期端口（ADR-0003「关弹窗即清」）：boot 建连一条零消息往来的
// 长连接，断连即 SW 清待确认批次——不用 pagehide 发 DISCARD（ADR-0003 已
// 否决：卸载期 sendMessage 投递不可靠），端口的生灭本身就是信号。
openPopupLifecyclePort();

// 打开即：拉一次计数 + 拉一次登录态 + 拉一次推送状态。不自动采集——对当前页
// 的采集只由「采集当前页」按钮显式触发（issue #39 v1.1-T2），点图标只开弹窗。
void refreshCounts();
void refreshLogin();
void refreshPushStatus().then(startPushStatusPolling);

/**
 * 右键菜单唤起分流（issue #40 v1.1-T3，决议 B1/B3/B4）：openPopup 无「打开
 * 原因」参数，SW 侧点击菜单项后写 storage.session 的 openReason 标记再
 * openPopup；本处在 boot 时一次性消费（读到即清，先清后执行，防中断残留）：
 * - "collect" → 复用「采集当前页」按钮路径 void collect()（同一确认闸门，
 *   待确认批次呈现；无独立链路，由 SW 单测的标记写入 + 既有按钮路径 e2e
 *   组合保证）；
 * - "upload" → 上传画布 focus()（tabindex=0 已就位，直达上传入口）；
 * - 无标记 → 默认态（什么都不做）：点工具栏图标打开的 popup 不经过 SW 写
 *   标记路径，不受标记影响；标记只在右键菜单路径写入、popup 一次性消费。
 */
async function applyOpenReason(): Promise<void> {
  try {
    const reason = await consumeOpenReason(chromeOpenReasonSession);
    if (reason === "collect") {
      void collect();
    } else if (reason === "upload") {
      uploadCanvas?.focus();
    }
  } catch {
    // storage.session 读/清失败（code-review 补充）：静默降级默认态——与 SW
    // 侧写失败降级对称；否则 consumeOpenReason 的 reject 会成为启动期
    // unhandled rejection（void 调用无人兜底）
  }
}
void applyOpenReason();

export {};
