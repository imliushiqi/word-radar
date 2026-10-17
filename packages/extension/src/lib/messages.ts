import type { WordEntry } from "@word-radar/core";
import type { Counts } from "./word-repository.js";
// 类型依赖单向：messages ← push-coordinator（生产者），无环
// （push-coordinator 不 import messages，已核）。
import type { PushProgress as PushStatus } from "./push-coordinator.js";
// 类型依赖单向：messages ← pending-batch（生产者），无环
// （pending-batch 只 import @word-radar/core 类型，issue #54 Wave D）。
import type { BatchSource } from "./pending-batch.js";

/**
 * 驻留批来源。唯一定义在 pending-batch（领域 module），此处 re-export 供
 * 消息协议使用方免于直连批次模块（同 Counts / PushStatus 先例）。
 */
export type { BatchSource };

/**
 * 词库计数。唯一定义在 word-repository（数据层），此处 re-export 供
 * 消息协议使用方免于直连仓储模块。
 */
export type { Counts };

/** Counts 应答守卫：total / pending 均为 number 才算合法（畸形一律降级 null）。 */
export function isCounts(value: unknown): value is Counts {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.total === "number" && typeof obj.pending === "number";
}

/**
 * 扩展内部消息协议。
 *
 * 流向：
 * - popup → content：`COLLECT_WORDS`（tabs.sendMessage，触发当前页提取）
 * - content → popup：sendResponse 回 `CollectResponse`（同步应答，携带确认页预览）
 * - content → background：`WORDS_COLLECTED`（runtime.sendMessage，携带词条；
 *   SW 只把批次驻留内存（待确认批次）并应答新词 diff，不写库不推送）
 * - popup → background：`GET_COUNTS`（查 total/pending）
 *   + `CONFIRM_COLLECTED`（确认：批次合并入词库 + 触发一轮推送全部待推）
 *   + `DISCARD_COLLECTED`（取消：丢弃待确认批次）
 * - popup → background（T11）：`EXPORT_CSV`（导出词库为 CSV 文本）
 *   + `IMPORT_CSV`（CSV 文本同过确认闸门：驻留待确认批次，不直接入库）
 * - popup → background（issue #24；#38 改文件批）：`UPLOAD_FILE`（本地纯文本
 *   文件批整批算一次采集，同过确认闸门；html/xml 由 popup 侧预处理为纯文本）
 * - popup → background（issue #42 v1.1-T5）：`UPLOAD_TEXT`（画布粘贴的纯文本
 *   直进提取管线——无文件名/后缀概念、不过白名单，同过确认闸门）
 * - popup → background（issue #54 Wave D）：`GET_BATCH_STATE`（查询 SW 内存
 *   中驻留待确认批次的来源——覆盖闸门的会话内真相查询，popup 不再养影子
 *   记忆；ADR-0003 后批次不跨弹窗存活，boot 恢复用途已退役，本查询只在
 *   popup 存活期内有意义）
 * - popup → background（架构审查 B2）：`TRIGGER_PUSH`（登录检查成功后显式
 *   触发一轮登录恢复推送；CHECK_LOGIN 自此是纯查询，副作用已拔除）
 *
 * background 是 WORDS_COLLECTED / GET_COUNTS / CONFIRM_COLLECTED /
 * DISCARD_COLLECTED / EXPORT_CSV / IMPORT_CSV / UPLOAD_FILE / UPLOAD_TEXT /
 * TRIGGER_PUSH 的唯一接收方
 * （独占 IndexedDB 写入 + 推送调度 + 所有 HTTP）。
 */

export const COLLECT_WORDS = "COLLECT_WORDS" as const;
export const WORDS_COLLECTED = "WORDS_COLLECTED" as const;
export const CONFIRM_COLLECTED = "CONFIRM_COLLECTED" as const;
export const DISCARD_COLLECTED = "DISCARD_COLLECTED" as const;
export const GET_COUNTS = "GET_COUNTS" as const;
export const CHECK_LOGIN = "CHECK_LOGIN" as const;
export const RETRY_PUSH = "RETRY_PUSH" as const;
export const TRIGGER_PUSH = "TRIGGER_PUSH" as const;
export const GET_PUSH_STATUS = "GET_PUSH_STATUS" as const;
export const EXPORT_CSV = "EXPORT_CSV" as const;
export const IMPORT_CSV = "IMPORT_CSV" as const;
export const UPLOAD_FILE = "UPLOAD_FILE" as const;
export const UPLOAD_TEXT = "UPLOAD_TEXT" as const;
export const GET_BATCH_STATE = "GET_BATCH_STATE" as const;

/**
 * 上传文件采集允许的纯文本后缀（issue #24 验收修订放宽；issue #38 v1.1-T1
 * 扩至 17 项：新增字幕 srt/vtt/lrc、轻标记 org/rst/adoc、字幕高级格式
 * ass/ssa 与结构文档 html/xml；rtf 为富文本格式，明确不进）。
 * popup 文件选择器的 accept 过滤与 SW 的后缀校验共用这一份清单。
 *
 * 注意：这里的 .csv 走自然语言提取管线（extractWordEntries，从文本中
 * 提词），不是 IMPORT_CSV 的 lemma,flags 结构化解析——用户明确决策：
 * 上传入口一律当纯文本，结构化词表只走导入入口。html/xml 由 popup 侧
 * 预处理为纯文本（html-text.ts，issue #38 决议 A2）后才进消息，SW 收到的
 * text 一律当纯文本。
 */
export const UPLOAD_TEXT_SUFFIXES = [
  "txt",
  "md",
  "markdown",
  "csv",
  "log",
  "text",
  "json",
  "srt",
  "vtt",
  "lrc",
  "org",
  "rst",
  "adoc",
  "ass",
  "ssa",
  "html",
  "xml",
] as const;

/**
 * 上传批的双上限（issue #41 决议 A7）：文件数 / 总字节，量级实现期可调。
 * 拖放画布路径在 popup 侧按此整批校验（filterUploadFiles，用 File.size
 * 元数据、不读内容）；超限 = 整批拒绝 + 明确反馈，绝不静默截断。
 */
export const UPLOAD_LIMITS = {
  maxFiles: 200,
  maxTotalBytes: 20 * 1024 * 1024,
} as const;

/** 无后缀文件（含 .gitignore 式点开头隐藏文件）的类别占位：空串排序最前，展示层转 i18n 文案。 */
export const NO_SUFFIX = "";

/**
 * 文件名后缀小写化；点开头（".gitignore" 式隐藏文件，含 ".txt"）/ 以点结尾 /
 * 无点一律视为无后缀。popup 拖放过滤（drop-files.ts）与 SW 后缀校验
 * （background-listener.ts）共用这一份实现，两层永不分歧（code-review P0：
 * 此前 SW 侧用 lower.endsWith(".suffix") 判定，会把点开头的 ".txt" 误判为
 * 合法后缀，与拖放过滤的 NO_SUFFIX 语义分歧）。
 */
export function suffixOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return NO_SUFFIX;
  return name.slice(dot + 1).toLowerCase();
}

/**
 * 白名单后缀的人类可读清单（".txt / .md / …"）：SW 整批拒绝的 detail 渲染
 * 与 popup 的错误文案共用同一份格式化，两层永不分歧。
 */
export function formatSuffixList(
  suffixes: readonly string[] = UPLOAD_TEXT_SUFFIXES,
): string {
  return suffixes.map((suffix) => `.${suffix}`).join(" / ");
}

/**
 * 推送轮状态。唯一定义在 push-coordinator（生产者：PushProgress，与
 * PushCoordinator.getStatus / 进度回调同型），此处别名 re-export 供消息协议
 * 消费方沿用 PushStatus 名（同构双胞胎合一，issue #54 Wave B）。
 */
export type { PushStatus };

/**
 * PushStatus 应答守卫：phase 枚举合法 + 六个计数字段均为 number
 * （current / error 可选，不校验）。原 sw-channel 私有实现原样迁入。
 */
export function isPushStatus(value: unknown): value is PushStatus {
  if (typeof value !== "object" || value === null) return false;
  const status = value as Record<string, unknown>;
  return (
    ["idle", "running", "paused", "completed"].includes(String(status.phase)) &&
    (["total", "processed", "succeeded", "existing", "failed", "pending"] as const).every(
      (field) => typeof status[field] === "number",
    )
  );
}

export interface RetryPushMessage { type: typeof RETRY_PUSH }
export interface GetPushStatusMessage { type: typeof GET_PUSH_STATUS }

/**
 * popup → background（架构审查 B2）：登录恢复轮的显式触发。与 RETRY_PUSH
 * 的语义分界：RETRY 是用户显式重试（无条件 start），本消息是恢复兜底——
 * 准入策略（空池跳过 / 查库失败跳过，issue #36）统一在 SW 侧 push-trigger。
 */
export interface TriggerPushMessage { type: typeof TRIGGER_PUSH }

/** popup → content：请求对当前活动标签页执行一次采集。 */
export interface CollectWordsMessage {
  type: typeof COLLECT_WORDS;
}

/**
 * content → background：一次采集的词条结果（SW 只驻留内存，不入库）。
 * filteredCount 是收词过滤拦截数（issue #43）：在提取发生地（content script）
 * 产生，SW 不消费、只随 BatchPreview 原样透传回 popup。
 */
export interface WordsCollectedMessage {
  type: typeof WORDS_COLLECTED;
  entries: WordEntry[];
  /** 本次提取被收词过滤拦截的词条数（≥0）。 */
  filteredCount: number;
}

/**
 * 确认页预览：新词 = 与本地词库的 lemma diff（零网络请求）。
 * SW 收到 WORDS_COLLECTED 后应答此结构；content 透传给 popup。
 * filteredCount（issue #43）：提取管线拦截数——网页/上传采集携带真实统计，
 * IMPORT_CSV 不经提取管线、恒为 0（popup 对 0 不渲染过滤行；字段必填，
 * 「可选三态」已收敛为单一 number，issue #58-6b）。
 */
export interface BatchPreview {
  /** 本次采集词条总数。 */
  total: number;
  /** 新词数（本地词库没有的 lemma）。 */
  newCount: number;
  /** 收词过滤拦截数（≥0；CSV 导入不经提取管线，恒为 0）。 */
  filteredCount: number;
}

/** popup → background：确认待确认批次（合并入词库 + 触发一轮推送全部待推）。 */
export interface ConfirmCollectedMessage {
  type: typeof CONFIRM_COLLECTED;
}

/** popup → background：取消（丢弃 SW 内存中的待确认批次）。 */
export interface DiscardCollectedMessage {
  type: typeof DISCARD_COLLECTED;
}

/** popup → background：查询词库累计 / 待推计数。 */
export interface GetCountsMessage {
  type: typeof GET_COUNTS;
}

/**
 * popup → background：触发一次 `bbdc.cn/api/check-login`，
 * 由 SW 唯一持有 HTTP（spec §扩展行为）。
 * 应答：`CheckLoginResponse`（见下）。
 */
export interface CheckLoginMessage {
  type: typeof CHECK_LOGIN;
}

/**
 * popup → background（T11）：导出整个词库为 `lemma,flags` CSV 文本。
 * 编解码复用 core 的 stringifyWordListCsv，与 CLI merge 同源。
 * 应答：`ExportCsvResponse`。
 */
export interface ExportCsvMessage {
  type: typeof EXPORT_CSV;
}

/**
 * popup → background（T11，review S-3 改走确认闸门）：导入一份 CSV 文本。
 * 解析 + 新词 diff 后只驻留待确认批次（与采集批次同形态），应答
 * `BatchPreview`；合并入库与推送仅由 `CONFIRM_COLLECTED` 触发。
 * 解析失败时不产生任何写入，应答 {ok:false,error}（含文件名与行号）。
 */
export interface ImportCsvMessage {
  type: typeof IMPORT_CSV;
  csvText: string;
  /** 源文件名，仅用于错误提示包装。 */
  fileName: string;
}

/** 文件批的单个成员（issue #38 v1.1-T1）：文件名 + popup 侧读出的完整文本。 */
export interface UploadedFilePart {
  name: string;
  text: string;
}

/**
 * popup → background（issue #24 验收修订；issue #38 v1.1-T1 改文件批）：
 * 上传一次操作选中的全部本地纯文本文件（后缀见 UPLOAD_TEXT_SUFFIXES 17 项）。
 * 整批 = 一次采集：全部文件文本合并后走与网页采集相同的 core 提取管线
 * （extractWordEntries），提取结果只驻留待确认批次（与采集/导入批次同形态），
 * 应答 `BatchPreview`；入库与推送仅由 `CONFIRM_COLLECTED` 触发。
 * 与 IMPORT_CSV（lemma,flags CSV）语义不同：这是自然语言文本，不是结构化
 * 词表——即便上传 .csv 也当纯文本提词，不走结构化解析（用户明确决策）。
 * 任一文件名后缀不合法 → 整批拒绝，零写入，应答 {ok:false,error}
 * （含首个非法文件名与支持后缀清单）。html/xml 已由 popup 侧预处理为
 * 纯文本（DOMParser 是浏览器 API，见 html-text.ts），SW 收到的 text 一律
 * 当纯文本。
 */
export interface UploadFileMessage {
  type: typeof UPLOAD_FILE;
  /** 文件批：每项 {name, text}（html/xml 的 text 已是预处理后的纯文本）。 */
  files: UploadedFilePart[];
}

/**
 * popup → background（issue #42 v1.1-T5 决议 A3）：画布粘贴的纯文本。
 * 与 UPLOAD_FILE 的区别：粘贴文本无文件名/后缀概念——不过 UPLOAD_TEXT_SUFFIXES
 * 白名单、无文件批、无双上限（与网页采集的整页文本一致），text 直接进与
 * 网页采集相同的 core 提取管线（extractWordEntries），提取结果只驻留待确认
 * 批次（与采集/导入/上传批次同形态），应答 `BatchPreview`；入库与推送仅由
 * `CONFIRM_COLLECTED` 触发。驻留即覆盖旧批次（单驻留语义），popup 侧覆盖
 * 闸门语义与拖放/点选一致（upload 驻留批静默替换，collect/import 驻留批
 * 内联确认条询问）。粘贴的文件走 UPLOAD_FILE 通道（决议 A4，与拖放同语义），
 * 不经本消息。
 */
export interface UploadTextMessage {
  type: typeof UPLOAD_TEXT;
  /** 粘贴的纯文本（popup 侧已 trim，空串在 popup 侧静默忽略、不会发出）。 */
  text: string;
}

/**
 * popup → background（issue #54 Wave D）：查询 SW 内存中驻留待确认批次的
 * 来源（无驻留批 = null）。这是 popup 覆盖闸门的会话内真相查询——此前
 * popup 养 lastBatchSource 影子记账，重开弹窗即失忆，collect/import 驻留批
 * 被新上传静默替换（决议 A5 豁口）。ADR-0003（关弹窗即清）后批次不跨弹窗
 * 存活，本查询退为覆盖闸门的单会话判定依据，不再是跨会话恢复通道。
 * 应答：`BatchStateResponse`。
 */
export interface GetBatchStateMessage {
  type: typeof GET_BATCH_STATE;
}

/** background → popup 的批次状态应答：source 为三来源之一，无驻留批为 null。 */
export type BatchStateResponse = { source: BatchSource | null };

// ---------------------------------------------------------------------------
// 错误码协议（issue #54 架构审查 C）：SW → popup 应答失败分支的 error 字段
// 唯一定义在此（守卫与类型之家），按操作分组。「*-unavailable」成员仅由
// popup 侧 sw-channel 在 SW 不可达 / 应答畸形时归一产生，SW 永不产生。
// popup 消费端按码查表渲染本地化文案，原始码不再漏到界面；带细节的真错误
// （CSV 行号 / 非法后缀文件名）走可选 detail 自由文本，插值只留给它们。
// ---------------------------------------------------------------------------

/** 确认操作（CONFIRM_COLLECTED）的错误码。 */
export type ConfirmError =
  | "no-pending-batch" // 无驻留批（重复确认 / 取消后确认）
  | "confirm-failed" // 合并入词库失败（批次保留，可重试）
  | "confirm-unavailable"; // sw-channel 归一：SW 不可达 / 应答畸形

/** CSV 导出（EXPORT_CSV）的错误码。 */
export type ExportCsvError = "export-failed" | "export-unavailable";

/** CSV 导入（IMPORT_CSV）的错误码；解析失败另带 detail（文件名 + 行号）。 */
export type ImportCsvError = "import-failed" | "import-unavailable";

/** 上传采集（UPLOAD_FILE / UPLOAD_TEXT）的错误码。 */
export type UploadError =
  | "upload-failed" // 提取 / 新词 diff 管线失败（细节已写错误日志）
  | "upload-bad-suffix" // 任一文件后缀非法 → 整批拒绝（detail = 首个非法文件名）
  | "empty-upload-batch" // 空文件批（SW 防御层，popup 三入口已挡）
  | "empty-upload-text" // 全空白粘贴文本（SW 防御层，popup 已挡）
  | "upload-unavailable"; // sw-channel 归一：SW 不可达 / 应答畸形

/** 登录检查（CHECK_LOGIN）的错误码（SW 兜底分支；popup 侧归一为未登录）。 */
export type CheckLoginError = "check-login-failed";

/** 计数查询（GET_COUNTS）的错误码（popup 侧降级骨架，不出界面）。 */
export type CountsError = "counts-failed";

/** 采集预览（WORDS_COLLECTED 应答）的错误码（content script 转「请重新采集」，不直达用户）。 */
export type PreviewError = "preview-failed";

/**
 * SW 侧实际产生的各操作错误码清单（isFailureOutcome 的判定域，含归一码——
 * SW 产生归一码虽不可能，放行无害）。新增码四处缺一都会被拦下：先进
 * union（编译）、再进清单（本文件的字面值锁定测试）、最后补 popup 文案表
 * （Record 键全量，编译）与三个 locale（locale 单测）。
 */
export const CONFIRM_ERRORS = [
  "no-pending-batch",
  "confirm-failed",
  "confirm-unavailable",
] as const satisfies readonly ConfirmError[];
export const EXPORT_CSV_ERRORS = [
  "export-failed",
  "export-unavailable",
] as const satisfies readonly ExportCsvError[];
export const IMPORT_CSV_ERRORS = [
  "import-failed",
  "import-unavailable",
] as const satisfies readonly ImportCsvError[];
export const UPLOAD_ERRORS = [
  "upload-failed",
  "upload-bad-suffix",
  "empty-upload-batch",
  "empty-upload-text",
  "upload-unavailable",
] as const satisfies readonly UploadError[];
export const CHECK_LOGIN_ERRORS = [
  "check-login-failed",
] as const satisfies readonly CheckLoginError[];

/**
 * SW 应答失败分支的单一守卫：{ok:false, error} 且 error 为该操作的已知码
 * （可选 detail 须为字符串）。sw-channel 的收窄据此收敛（原三份手写形状
 * 判定 + exportCsv 的 messages 守卫统一到此）；畸形应答返回 false，由调用
 * 方归一为对应 *-unavailable。
 */
export function isFailureOutcome<E extends string>(
  value: unknown,
  codes: readonly E[],
): value is { ok: false; error: E; detail?: string } {
  if (!isObject(value)) return false;
  return (
    value.ok === false &&
    typeof value.error === "string" &&
    (codes as readonly string[]).includes(value.error) &&
    (value.detail === undefined || typeof value.detail === "string")
  );
}

/**
 * SW 应答失败分支的统一形状：类型化错误码 + 可选细节（自由文本，只给带
 * 细节的真错误）。sendResponse 联合与 resideAndRespond 的 respond 均以此
 * 收口，不再出现裸 string error。
 */
export type FailureResponse<E extends string = ConfirmError | CountsError | ImportCsvError | UploadError | PreviewError> = {
  ok: false;
  error: E;
  detail?: string;
};

/** service worker → popup 的导出应答。 */
export type ExportCsvResponse =
  | { ok: true; csv: string }
  | { ok: false; error: ExportCsvError };

/** service worker → popup 的导入应答：成功为待确认批次预览，失败为错误码（+解析细节）。 */
export type ImportCsvResponse =
  | BatchPreview
  | { ok: false; error: ImportCsvError; detail?: string };

/**
 * service worker → popup 的登录检查应答：
 * - `{loggedIn:true}` — 确认已登录
 * - `{loggedIn:false}` — 未登录或接口非 200 result_code
 * - `{ok:false, error}` — 网络/解析失败（auth 错误归一到 loggedIn:false，由 SW 兜底）
 */
export type CheckLoginResponse =
  | { loggedIn: true }
  | { loggedIn: false }
  | { ok: false; error: CheckLoginError };

export type ExtensionMessage =
  | CollectWordsMessage
  | WordsCollectedMessage
  | ConfirmCollectedMessage
  | DiscardCollectedMessage
  | GetCountsMessage
  | CheckLoginMessage
  | RetryPushMessage
  | TriggerPushMessage
  | GetPushStatusMessage
  | ExportCsvMessage
  | ImportCsvMessage
  | UploadFileMessage
  | UploadTextMessage
  | GetBatchStateMessage;

/**
 * content → popup 的同步应答：成功携带确认页预览（总数 + 新词数），
 * 失败携带错误。
 */
export type CollectResponse =
  | ({ ok: true } & BatchPreview)
  | { ok: false; error: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isWordEntry(value: unknown): value is WordEntry {
  if (!isObject(value)) return false;
  return typeof value.lemma === "string" && typeof value.flags === "number";
}

export function isCollectWordsMessage(value: unknown): value is CollectWordsMessage {
  return isObject(value) && value.type === COLLECT_WORDS;
}

export function isWordsCollectedMessage(
  value: unknown,
): value is WordsCollectedMessage {
  return (
    isObject(value) &&
    value.type === WORDS_COLLECTED &&
    Array.isArray(value.entries) &&
    value.entries.every(isWordEntry) &&
    typeof value.filteredCount === "number" &&
    value.filteredCount >= 0
  );
}

export function isBatchPreview(value: unknown): value is BatchPreview {
  return (
    isObject(value) &&
    typeof value.total === "number" &&
    typeof value.newCount === "number" &&
    // filteredCount 必填（issue #58-6b）：非负 number，缺省即畸形按整体拒绝
    typeof value.filteredCount === "number" &&
    value.filteredCount >= 0
  );
}

export function isConfirmCollectedMessage(
  value: unknown,
): value is ConfirmCollectedMessage {
  return isObject(value) && value.type === CONFIRM_COLLECTED;
}

export function isDiscardCollectedMessage(
  value: unknown,
): value is DiscardCollectedMessage {
  return isObject(value) && value.type === DISCARD_COLLECTED;
}

export function isGetCountsMessage(value: unknown): value is GetCountsMessage {
  return isObject(value) && value.type === GET_COUNTS;
}

export function isCheckLoginMessage(value: unknown): value is CheckLoginMessage {
  return isObject(value) && value.type === CHECK_LOGIN;
}

export function isRetryPushMessage(value: unknown): value is RetryPushMessage {
  return isObject(value) && value.type === RETRY_PUSH;
}

export function isTriggerPushMessage(value: unknown): value is TriggerPushMessage {
  return isObject(value) && value.type === TRIGGER_PUSH;
}

export function isGetPushStatusMessage(value: unknown): value is GetPushStatusMessage {
  return isObject(value) && value.type === GET_PUSH_STATUS;
}

export function isExportCsvMessage(value: unknown): value is ExportCsvMessage {
  return isObject(value) && value.type === EXPORT_CSV;
}

export function isImportCsvMessage(
  value: unknown,
): value is ImportCsvMessage {
  return (
    isObject(value) &&
    value.type === IMPORT_CSV &&
    typeof value.csvText === "string" &&
    typeof value.fileName === "string"
  );
}

export function isUploadFileMessage(
  value: unknown,
): value is UploadFileMessage {
  return (
    isObject(value) &&
    value.type === UPLOAD_FILE &&
    Array.isArray(value.files) &&
    value.files.every(
      (part) =>
        isObject(part) &&
        typeof part.name === "string" &&
        typeof part.text === "string",
    )
  );
}

export function isUploadTextMessage(
  value: unknown,
): value is UploadTextMessage {
  return (
    isObject(value) &&
    value.type === UPLOAD_TEXT &&
    typeof value.text === "string"
  );
}

export function isGetBatchStateMessage(
  value: unknown,
): value is GetBatchStateMessage {
  return isObject(value) && value.type === GET_BATCH_STATE;
}

/**
 * BatchStateResponse 守卫：source 必须为三来源字面量之一或 null
 * （畸形一律拒绝，由 sw-channel 降级为 null = 无驻留批）。
 */
export function isBatchStateResponse(value: unknown): value is BatchStateResponse {
  if (!isObject(value)) return false;
  return (
    value.source === null ||
    value.source === "collect" ||
    value.source === "import" ||
    value.source === "upload"
  );
}

export function isExportCsvResponse(value: unknown): value is ExportCsvResponse {
  if (!isObject(value)) return false;
  if (value.ok === true) return typeof value.csv === "string";
  // 失败分支走统一谓词（架构审查 C）：未知码一律拒绝，sw-channel 归一降级
  return isFailureOutcome(value, EXPORT_CSV_ERRORS);
}

export function isCheckLoginResponse(value: unknown): value is CheckLoginResponse {
  if (!isObject(value)) return false;
  if (value.loggedIn === true) return true;
  if (value.loggedIn === false) return true;
  return isFailureOutcome(value, CHECK_LOGIN_ERRORS);
}

export function isCollectResponse(value: unknown): value is CollectResponse {
  if (!isObject(value)) return false;
  if (value.ok === true) return isBatchPreview(value);
  if (value.ok === false) return typeof value.error === "string";
  return false;
}
