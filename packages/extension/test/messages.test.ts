import { describe, expect, it } from "vitest";
import {
  CHECK_LOGIN,
  COLLECT_WORDS,
  CONFIRM_COLLECTED,
  CONFIRM_ERRORS,
  DISCARD_COLLECTED,
  EXPORT_CSV,
  EXPORT_CSV_ERRORS,
  GET_BATCH_STATE,
  GET_COUNTS,
  IMPORT_CSV,
  IMPORT_CSV_ERRORS,
  TRIGGER_PUSH,
  UPLOAD_ERRORS,
  WORDS_COLLECTED,
  isCheckLoginMessage,
  isCheckLoginResponse,
  isConfirmCollectedMessage,
  isDiscardCollectedMessage,
  isCollectResponse,
  isCollectWordsMessage,
  isExportCsvMessage,
  isExportCsvResponse,
  isFailureOutcome,
  isGetCountsMessage,
  isImportCsvMessage,
  isTriggerPushMessage,
  isUploadFileMessage,
  isUploadTextMessage,
  isBatchPreview,
  isGetBatchStateMessage,
  isBatchStateResponse,
  UPLOAD_FILE,
  UPLOAD_TEXT,
  NO_SUFFIX,
  suffixOf,
  isWordsCollectedMessage,
} from "../src/lib/messages.js";

describe("消息协议常量", () => {
  it("锁定 type 字段字面值", () => {
    expect(COLLECT_WORDS).toBe("COLLECT_WORDS");
    expect(WORDS_COLLECTED).toBe("WORDS_COLLECTED");
    expect(GET_COUNTS).toBe("GET_COUNTS");
    expect(CHECK_LOGIN).toBe("CHECK_LOGIN");
    expect(CONFIRM_COLLECTED).toBe("CONFIRM_COLLECTED");
    expect(DISCARD_COLLECTED).toBe("DISCARD_COLLECTED");
  });
});

describe("isCollectWordsMessage", () => {
  it("接受合法消息", () => {
    expect(isCollectWordsMessage({ type: "COLLECT_WORDS" })).toBe(true);
  });

  it("拒绝非对象与错误 type", () => {
    expect(isCollectWordsMessage(null)).toBe(false);
    expect(isCollectWordsMessage(undefined)).toBe(false);
    expect(isCollectWordsMessage("COLLECT_WORDS")).toBe(false);
    expect(isCollectWordsMessage({})).toBe(false);
    expect(isCollectWordsMessage({ type: "WORDS_COLLECTED" })).toBe(false);
    expect(isCollectWordsMessage({ type: 42 })).toBe(false);
  });
});

describe("isWordsCollectedMessage", () => {
  it("接受合法消息（含空词条数组）", () => {
    expect(
      isWordsCollectedMessage({
        type: "WORDS_COLLECTED",
        entries: [{ lemma: "run", flags: 0 }],
        filteredCount: 2,
      }),
    ).toBe(true);
    expect(
      isWordsCollectedMessage({
        type: "WORDS_COLLECTED",
        entries: [],
        filteredCount: 0,
      }),
    ).toBe(true);
  });

  it("拒绝缺 entries、非数组 entries、畸形词条与畸形 filteredCount", () => {
    // 缺 filteredCount：必填字段（提取发生地恒产生，issue #43）
    expect(isWordsCollectedMessage({ type: "WORDS_COLLECTED", entries: [] })).toBe(false);
    expect(
      isWordsCollectedMessage({
        type: "WORDS_COLLECTED",
        entries: [{ lemma: "run", flags: 0 }],
        filteredCount: -1,
      }),
    ).toBe(false);
    expect(
      isWordsCollectedMessage({
        type: "WORDS_COLLECTED",
        entries: [{ lemma: "run", flags: 0 }],
        filteredCount: "2",
      }),
    ).toBe(false);
    expect(isWordsCollectedMessage({ type: "WORDS_COLLECTED" })).toBe(false);
    expect(
      isWordsCollectedMessage({ type: "WORDS_COLLECTED", entries: "run" }),
    ).toBe(false);
    expect(
      isWordsCollectedMessage({
        type: "WORDS_COLLECTED",
        entries: [{ lemma: "run" }],
      }),
    ).toBe(false);
    expect(
      isWordsCollectedMessage({
        type: "WORDS_COLLECTED",
        entries: [{ lemma: 1, flags: 0 }],
      }),
    ).toBe(false);
    expect(isWordsCollectedMessage(null)).toBe(false);
  });
});

describe("isBatchPreview（filteredCount 必填，issue #58-6b）", () => {
  it("接受合法 filteredCount（含 CSV 导入的恒 0）", () => {
    expect(isBatchPreview({ total: 3, newCount: 2, filteredCount: 0 })).toBe(true); // CSV 导入恒 0
    expect(isBatchPreview({ total: 3, newCount: 2, filteredCount: 1 })).toBe(true);
    expect(isBatchPreview({ total: 0, newCount: 0, filteredCount: 0 })).toBe(true);
  });

  it("拒绝畸形形状：缺 total/newCount/filteredCount 与非法 filteredCount", () => {
    expect(isBatchPreview({ total: "3", newCount: 2, filteredCount: 0 })).toBe(false);
    expect(isBatchPreview({ total: 3, newCount: null, filteredCount: 0 })).toBe(false);
    expect(isBatchPreview({ total: 3, newCount: 2 })).toBe(false); // 缺 filteredCount：必填，缺省即畸形
    expect(isBatchPreview({ total: 3, newCount: 2, filteredCount: -1 })).toBe(false);
    expect(isBatchPreview({ total: 3, newCount: 2, filteredCount: "1" })).toBe(false);
    expect(isBatchPreview(null)).toBe(false);
  });
});

describe("isGetCountsMessage", () => {
  it("接受合法消息", () => {
    expect(isGetCountsMessage({ type: "GET_COUNTS" })).toBe(true);
  });

  it("拒绝其他 type 与畸形值", () => {
    expect(isGetCountsMessage({ type: "OTHER" })).toBe(false);
    expect(isGetCountsMessage(null)).toBe(false);
    expect(isGetCountsMessage(42)).toBe(false);
  });
});

describe("isCollectResponse（确认页预览）", () => {
  it("接受成功（total + newCount + filteredCount）与失败两种形态", () => {
    expect(isCollectResponse({ ok: true, total: 3, newCount: 2, filteredCount: 1 })).toBe(true);
    expect(isCollectResponse({ ok: true, total: 0, newCount: 0, filteredCount: 0 })).toBe(true);
    expect(isCollectResponse({ ok: false, error: "boom" })).toBe(true);
  });

  it("拒绝畸形应答", () => {
    expect(isCollectResponse({ ok: true })).toBe(false);
    expect(isCollectResponse({ ok: true, total: "3", newCount: 0, filteredCount: 0 })).toBe(false);
    expect(isCollectResponse({ ok: true, total: 3, filteredCount: 0 })).toBe(false); // 缺 newCount
    expect(isCollectResponse({ ok: true, total: 3, newCount: 2 })).toBe(false); // 缺 filteredCount（必填化）
    expect(isCollectResponse({ ok: false })).toBe(false);
    expect(isCollectResponse(null)).toBe(false);
    expect(isCollectResponse("ok")).toBe(false);
  });
});

describe("isConfirmCollectedMessage", () => {
  it("接受合法消息、拒绝其他 type 与畸形值", () => {
    expect(isConfirmCollectedMessage({ type: "CONFIRM_COLLECTED" })).toBe(true);
    expect(isConfirmCollectedMessage({ type: "OTHER" })).toBe(false);
    expect(isConfirmCollectedMessage(null)).toBe(false);
    expect(isConfirmCollectedMessage(42)).toBe(false);
  });
});

describe("isDiscardCollectedMessage", () => {
  it("接受合法消息、拒绝其他 type 与畸形值", () => {
    expect(isDiscardCollectedMessage({ type: "DISCARD_COLLECTED" })).toBe(true);
    expect(isDiscardCollectedMessage({ type: "CONFIRM_COLLECTED" })).toBe(false);
    expect(isDiscardCollectedMessage(null)).toBe(false);
  });
});

describe("isCheckLoginMessage", () => {
  it("接受合法消息", () => {
    expect(isCheckLoginMessage({ type: "CHECK_LOGIN" })).toBe(true);
  });

  it("拒绝其他 type 与畸形值", () => {
    expect(isCheckLoginMessage({ type: "OTHER" })).toBe(false);
    expect(isCheckLoginMessage(null)).toBe(false);
    expect(isCheckLoginMessage(42)).toBe(false);
  });
});

describe("isCheckLoginResponse", () => {
  it("接受 loggedIn=true/false 与已知错误码的失败分支", () => {
    expect(isCheckLoginResponse({ loggedIn: true })).toBe(true);
    expect(isCheckLoginResponse({ loggedIn: false })).toBe(true);
    expect(isCheckLoginResponse({ ok: false, error: "check-login-failed" })).toBe(true);
  });

  it("拒绝畸形应答与未知错误码（架构审查 C：错误码收 union）", () => {
    expect(isCheckLoginResponse(null)).toBe(false);
    expect(isCheckLoginResponse({ loggedIn: "yes" })).toBe(false);
    expect(isCheckLoginResponse({ ok: false, error: "boom" })).toBe(false);
    expect(isCheckLoginResponse({ ok: false })).toBe(false);
    expect(isCheckLoginResponse({ ok: true })).toBe(false);
  });
});

describe("T11 导入/导出消息协议", () => {
  it("锁定 type 字段字面值", () => {
    expect(EXPORT_CSV).toBe("EXPORT_CSV");
    expect(IMPORT_CSV).toBe("IMPORT_CSV");
  });
});

describe("isExportCsvMessage", () => {
  it("接受合法消息", () => {
    expect(isExportCsvMessage({ type: "EXPORT_CSV" })).toBe(true);
  });

  it("拒绝其他 type 与畸形值", () => {
    expect(isExportCsvMessage({ type: "IMPORT_CSV" })).toBe(false);
    expect(isExportCsvMessage(null)).toBe(false);
    expect(isExportCsvMessage("EXPORT_CSV")).toBe(false);
    expect(isExportCsvMessage(42)).toBe(false);
  });
});

describe("isImportCsvMessage", () => {
  it("接受合法消息（含空 csvText）", () => {
    expect(
      isImportCsvMessage({ type: "IMPORT_CSV", csvText: "lemma,flags\n", fileName: "a.csv" }),
    ).toBe(true);
    expect(
      isImportCsvMessage({ type: "IMPORT_CSV", csvText: "", fileName: "a.csv" }),
    ).toBe(true);
  });

  it("拒绝缺字段、非字符串 csvText / fileName 与畸形值", () => {
    expect(isImportCsvMessage({ type: "IMPORT_CSV" })).toBe(false);
    expect(isImportCsvMessage({ type: "IMPORT_CSV", csvText: "x" })).toBe(false);
    expect(
      isImportCsvMessage({ type: "IMPORT_CSV", csvText: 1, fileName: "a.csv" }),
    ).toBe(false);
    expect(
      isImportCsvMessage({ type: "IMPORT_CSV", csvText: "x", fileName: 42 }),
    ).toBe(false);
    expect(isImportCsvMessage(null)).toBe(false);
  });
});

describe("isExportCsvResponse", () => {
  it("接受 {ok:true,csv} 与已知错误码的失败分支", () => {
    expect(isExportCsvResponse({ ok: true, csv: "lemma,flags\n" })).toBe(true);
    expect(isExportCsvResponse({ ok: false, error: "export-failed" })).toBe(true);
    expect(isExportCsvResponse({ ok: false, error: "export-unavailable" })).toBe(true);
  });

  it("拒绝畸形应答与未知错误码（架构审查 C：错误码收 union）", () => {
    expect(isExportCsvResponse(null)).toBe(false);
    expect(isExportCsvResponse({ ok: true })).toBe(false);
    expect(isExportCsvResponse({ ok: true, csv: 1 })).toBe(false);
    expect(isExportCsvResponse({ ok: false })).toBe(false);
    expect(isExportCsvResponse({ ok: false, error: "boom" })).toBe(false);
    expect(isExportCsvResponse("csv")).toBe(false);
  });
});

describe("isFailureOutcome（架构审查 C：sw-channel 四份手写失败判定的统一谓词）", () => {
  it("接受 {ok:false,error∈已知码}（含可选字符串 detail）", () => {
    expect(isFailureOutcome({ ok: false, error: "confirm-failed" }, CONFIRM_ERRORS)).toBe(true);
    expect(
      isFailureOutcome(
        { ok: false, error: "import-failed", detail: "bad.csv: line 3" },
        IMPORT_CSV_ERRORS,
      ),
    ).toBe(true);
    expect(isFailureOutcome({ ok: false, error: "upload-bad-suffix" }, UPLOAD_ERRORS)).toBe(true);
  });

  it("拒绝未知错误码（调用方归一为 *-unavailable）", () => {
    expect(isFailureOutcome({ ok: false, error: "boom" }, CONFIRM_ERRORS)).toBe(false);
    expect(isFailureOutcome({ ok: false, error: "export-failed" }, IMPORT_CSV_ERRORS)).toBe(false);
  });

  it("拒绝畸形 response：非对象 / ok 缺失或非 false / error 非字符串 / detail 非字符串", () => {
    expect(isFailureOutcome(null, CONFIRM_ERRORS)).toBe(false);
    expect(isFailureOutcome("garbage", CONFIRM_ERRORS)).toBe(false);
    expect(isFailureOutcome({ error: "confirm-failed" }, CONFIRM_ERRORS)).toBe(false);
    expect(isFailureOutcome({ ok: true, error: "confirm-failed" }, CONFIRM_ERRORS)).toBe(false);
    expect(isFailureOutcome({ ok: false }, CONFIRM_ERRORS)).toBe(false);
    expect(isFailureOutcome({ ok: false, error: 42 }, CONFIRM_ERRORS)).toBe(false);
    expect(
      isFailureOutcome({ ok: false, error: "import-failed", detail: 42 }, IMPORT_CSV_ERRORS),
    ).toBe(false);
  });

  it("码清单锁定字面值（协议漂移即测试失败）", () => {
    expect([...CONFIRM_ERRORS]).toEqual([
      "no-pending-batch",
      "confirm-failed",
      "confirm-unavailable",
    ]);
    expect([...EXPORT_CSV_ERRORS]).toEqual(["export-failed", "export-unavailable"]);
    expect([...IMPORT_CSV_ERRORS]).toEqual(["import-failed", "import-unavailable"]);
    expect([...UPLOAD_ERRORS]).toEqual([
      "upload-failed",
      "upload-bad-suffix",
      "empty-upload-batch",
      "empty-upload-text",
      "upload-unavailable",
    ]);
  });
});

describe("TRIGGER_PUSH（B2：CHECK_LOGIN 副作用拔除后的显式恢复轮通道）", () => {
  it("锁定 type 字段字面值", () => {
    expect(TRIGGER_PUSH).toBe("TRIGGER_PUSH");
  });

  it("守卫接受合法消息、拒绝其他 type 与畸形值", () => {
    expect(isTriggerPushMessage({ type: "TRIGGER_PUSH" })).toBe(true);
    expect(isTriggerPushMessage({ type: "RETRY_PUSH" })).toBe(false);
    expect(isTriggerPushMessage(null)).toBe(false);
    expect(isTriggerPushMessage(42)).toBe(false);
  });
});

describe("suffixOf（popup 拖放过滤与 SW 后缀校验的共用谓词，code-review P0）", () => {
  it("常规后缀：小写化返回", () => {
    expect(suffixOf("notes.TXT")).toBe("txt");
    expect(suffixOf("a.b.markdown")).toBe("markdown");
  });

  it("点开头文件（含 .txt 形态）一律视为无后缀——两层校验自此永不分歧", () => {
    expect(suffixOf(".txt")).toBe(NO_SUFFIX);
    expect(suffixOf(".gitignore")).toBe(NO_SUFFIX);
    expect(suffixOf(".hidden.md")).not.toBe(NO_SUFFIX); // 点在中间仍按后缀算
  });

  it("以点结尾 / 无点：无后缀", () => {
    expect(suffixOf("readme.")).toBe(NO_SUFFIX);
    expect(suffixOf("README")).toBe(NO_SUFFIX);
  });
});

describe("isUploadFileMessage（issue #38 文件批）", () => {
  it("接受合法文件批消息（含空 files 数组与空文本）", () => {
    expect(
      isUploadFileMessage({
        type: "UPLOAD_FILE",
        files: [{ name: "a.txt", text: "run" }],
      }),
    ).toBe(true);
    expect(isUploadFileMessage({ type: "UPLOAD_FILE", files: [] })).toBe(true);
    expect(
      isUploadFileMessage({
        type: "UPLOAD_FILE",
        files: [{ name: "a.txt", text: "" }],
      }),
    ).toBe(true);
  });

  it("拒绝缺 files、非数组 files、成员缺字段与畸形值", () => {
    expect(isUploadFileMessage({ type: "UPLOAD_FILE" })).toBe(false);
    expect(isUploadFileMessage({ type: "UPLOAD_FILE", files: "a.txt" })).toBe(false);
    expect(
      isUploadFileMessage({ type: "UPLOAD_FILE", files: [{ name: "a.txt" }] }),
    ).toBe(false);
    expect(
      isUploadFileMessage({ type: "UPLOAD_FILE", files: [{ text: "run" }] }),
    ).toBe(false);
    expect(
      isUploadFileMessage({ type: "UPLOAD_FILE", files: [{ name: 1, text: "run" }] }),
    ).toBe(false);
    // 旧单文件协议形状（text/fileName）不再被接受
    expect(
      isUploadFileMessage({ type: "UPLOAD_FILE", text: "run", fileName: "a.txt" }),
    ).toBe(false);
    expect(isUploadFileMessage(null)).toBe(false);
    expect(isUploadFileMessage(UPLOAD_FILE)).toBe(false);
  });
});

describe("isUploadTextMessage（issue #42 粘贴文本）", () => {
  it("锁定 type 字段字面值", () => {
    expect(UPLOAD_TEXT).toBe("UPLOAD_TEXT");
  });

  it("接受合法消息（含空串文本）", () => {
    expect(isUploadTextMessage({ type: "UPLOAD_TEXT", text: "run and jump" })).toBe(true);
    expect(isUploadTextMessage({ type: "UPLOAD_TEXT", text: "" })).toBe(true);
  });

  it("拒绝缺 text、非字符串 text 与畸形值", () => {
    expect(isUploadTextMessage({ type: "UPLOAD_TEXT" })).toBe(false);
    expect(isUploadTextMessage({ type: "UPLOAD_TEXT", text: 42 })).toBe(false);
    // 同为上传协议但形状不同：文件批消息不是文本消息
    expect(
      isUploadTextMessage({ type: "UPLOAD_FILE", files: [{ name: "a.txt", text: "run" }] }),
    ).toBe(false);
    expect(isUploadTextMessage(null)).toBe(false);
    expect(isUploadTextMessage(UPLOAD_TEXT)).toBe(false);
  });
});

describe("isGetBatchStateMessage / isBatchStateResponse（issue #54 Wave D）", () => {
  it("守卫接受 GET_BATCH_STATE 消息", () => {
    expect(isGetBatchStateMessage({ type: GET_BATCH_STATE })).toBe(true);
  });

  it("守卫拒绝非对象与错误 type", () => {
    expect(isGetBatchStateMessage(null)).toBe(false);
    expect(isGetBatchStateMessage({ type: "GET_COUNTS" })).toBe(false);
    expect(isGetBatchStateMessage({ type: 42 })).toBe(false);
  });

  it("应答守卫接受三来源字面量与 null", () => {
    expect(isBatchStateResponse({ source: "collect" })).toBe(true);
    expect(isBatchStateResponse({ source: "import" })).toBe(true);
    expect(isBatchStateResponse({ source: "upload" })).toBe(true);
    expect(isBatchStateResponse({ source: null })).toBe(true);
  });

  it("应答守卫拒绝畸形 source（未知值 / 缺字段 / 非对象）", () => {
    expect(isBatchStateResponse({ source: "warp" })).toBe(false);
    expect(isBatchStateResponse({})).toBe(false);
    expect(isBatchStateResponse(null)).toBe(false);
    expect(isBatchStateResponse("garbage")).toBe(false);
  });
});