/**
 * 导出文件名单测：word-radar-YYYYMMDD-HHmm.<ext>（本地时区，分钟粒度）。
 * 规则本体在 src/lib/export-file-name.ts（纯函数，popup.ts 消费）。
 */
import { describe, expect, it } from "vitest";
import { exportFileName } from "../src/lib/export-file-name.js";

describe("exportFileName", () => {
  it("CSV / 日志共用一份命名规则，仅扩展名不同", () => {
    const now = new Date(2026, 0, 2, 3, 4); // 本地 2026-01-02 03:04
    expect(exportFileName("csv", now)).toBe("word-radar-20260102-0304.csv");
    expect(exportFileName("log", now)).toBe("word-radar-20260102-0304.log");
  });

  it("月 / 日 / 时 / 分逐段两位补零", () => {
    const now = new Date(2026, 8, 5, 7, 8); // 本地 2026-09-05 07:08
    expect(exportFileName("csv", now)).toBe("word-radar-20260905-0708.csv");
  });
});
