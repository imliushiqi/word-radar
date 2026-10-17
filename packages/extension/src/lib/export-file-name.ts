/**
 * 导出文件名（popup 纯函数下沉，可单测）：word-radar-YYYYMMDD-HHmm.<ext>
 * （本地时区，分钟粒度）。CSV 导出（T11）与错误日志导出（issue #25）共用
 * 一份命名规则，仅扩展名不同。
 */

/** 导出文件名：word-radar-YYYYMMDD-HHmm.<extension>（本地时区）。 */
export function exportFileName(extension: string, now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (
    `word-radar-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}.${extension}`
  );
}
