/**
 * 上传侧的人类可读格式化（popup 纯函数下沉，可单测）：
 * - formatUploadBytes：字节换算（sweeper #27）——Math.ceil 换算会把 201 字节
 *   报成「1 MB」，误导用户以为触发的是体积上限；小批量按 B / KB 如实呈现，
 *   一位小数去尾零（1.0 KB → 1 KB）。上限常量本身是整 MB，展示侧仍写「20 MB」。
 * - renderUploadSummary：收录摘要（决议 A6）——只报后缀类别（去重排序，
 *   不展开文件名）。M>0 → 「已收录 N 个文件，忽略 M 个（.x .y）」；
 *   M=0 → 「已收录 N 个文件」。文案经 UploadSummaryTexts 注入（同
 *   confirm-card 的 texts 注入先例），后缀判定用 messages.ts 的 NO_SUFFIX。
 */
import { NO_SUFFIX } from "./messages.js";

export function formatUploadBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const trim = (value: string): string => value.replace(/\.0$/, "");
  if (bytes < 1024 * 1024) return `${trim((bytes / 1024).toFixed(1))} KB`;
  return `${trim((bytes / (1024 * 1024)).toFixed(1))} MB`;
}

/** 收录摘要的文案注入面（popup 的 i18n 适配层）。 */
export interface UploadSummaryTexts {
  files(acceptedCount: number): string;
  ignoredNoSuffix(): string;
  ignored(acceptedCount: number, ignoredCount: number, categories: string): string;
}

export function renderUploadSummary(
  acceptedCount: number,
  ignoredCount: number,
  ignoredSuffixes: readonly string[],
  texts: UploadSummaryTexts,
): string {
  if (ignoredCount === 0) return texts.files(acceptedCount);
  const categories = ignoredSuffixes
    .map((suffix) => (suffix === NO_SUFFIX ? texts.ignoredNoSuffix() : `.${suffix}`))
    .join(" ");
  return texts.ignored(acceptedCount, ignoredCount, categories);
}
