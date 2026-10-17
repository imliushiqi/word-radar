/**
 * 上传侧人类可读格式化单测：formatUploadBytes（sweeper #27）与
 * renderUploadSummary（决议 A6）。规则本体在 src/lib/upload-format.ts
 * （纯函数 + texts 注入，popup.ts 消费）。
 */
import { describe, expect, it } from "vitest";
import {
  formatUploadBytes,
  renderUploadSummary,
  type UploadSummaryTexts,
} from "../src/lib/upload-format.js";
import { NO_SUFFIX } from "../src/lib/messages.js";

describe("formatUploadBytes（sweeper #27：小批量不谎报 MB）", () => {
  it("KB 以下按 B 如实呈现（201 字节不得报成 1 MB）", () => {
    expect(formatUploadBytes(0)).toBe("0 B");
    expect(formatUploadBytes(1)).toBe("1 B");
    expect(formatUploadBytes(201)).toBe("201 B");
    expect(formatUploadBytes(1023)).toBe("1023 B");
  });

  it("KB 段一位小数、去尾零（1.0 KB → 1 KB）", () => {
    expect(formatUploadBytes(1024)).toBe("1 KB");
    expect(formatUploadBytes(1536)).toBe("1.5 KB");
    expect(formatUploadBytes(1100)).toBe("1.1 KB");
    expect(formatUploadBytes(1024 * 1024 - 1)).toBe("1024 KB");
  });

  it("MB 段同款换算（上限常量级体量展示为整 MB）", () => {
    expect(formatUploadBytes(1024 * 1024)).toBe("1 MB");
    expect(formatUploadBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatUploadBytes(20 * 1024 * 1024)).toBe("20 MB");
  });
});

describe("renderUploadSummary（决议 A6：只报后缀类别）", () => {
  const texts: UploadSummaryTexts = {
    files: (acceptedCount) => `files(${acceptedCount})`,
    ignoredNoSuffix: () => "no-suffix",
    ignored: (acceptedCount, ignoredCount, categories) =>
      `ignored(${acceptedCount},${ignoredCount},${categories})`,
  };

  it("M=0：只报收录数", () => {
    expect(renderUploadSummary(3, 0, [], texts)).toBe("files(3)");
  });

  it("M>0：后缀类别带点号、按给定顺序空格并置", () => {
    expect(renderUploadSummary(2, 2, ["png", "exe"], texts)).toBe(
      "ignored(2,2,.png .exe)",
    );
  });

  it("无后缀类别映射为 NO_SUFFIX 文案（不渲染「.」）", () => {
    expect(renderUploadSummary(1, 2, [NO_SUFFIX, "zip"], texts)).toBe(
      "ignored(1,2,no-suffix .zip)",
    );
  });
});
