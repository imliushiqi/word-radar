// @vitest-environment jsdom
/**
 * 上传编排状态机 module 单测（issue #54）：五手势汇入 dispatch 的三态生命
 * 周期（空闲 → 上传中 → 覆盖确认待决）从 popup.ts 模块级可变变量收进
 * src/lib/upload-coordinator.ts 后的可测矩阵。
 *
 * 覆盖行为合同（逐字保持自 popup 原实现）：
 * - 防重入同步前置（TOCTOU，50613bc）：busy 窗口内 dispatch 同步拒绝——
 *   闸门查询是 async 往返，置位必须发生在任何 await 之前；
 * - 覆盖闸门（决议 A5 / Wave D）：无驻留批放行；upload 驻留批 replacing
 *   直行；collect/import 驻留批拦下弹确认条；查询异常降级放行；
 * - 确认条 accept：执行暂存原料（replacing=false），收条但不复位 busy
 *   （作业收尾才复位），gate 不复查；
 * - dismiss / Esc：丢弃暂存原料并复位 busy，焦点回收画布（持焦时）；
 * - collect 打断（sweeper #24）：hasPendingAsk + dismissPending 组合；
 * - 失败恢复：作业抛错 → onUnexpectedError 一次 + 收尾复位；
 * - 原料分派：drop promise 空批静默；picker 取消（null）静默且闸门放行
 *   前不开 picker；text 通道进 processText。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createUploadCoordinator,
  type OverwriteAskDom,
  type UploadCoordinatorHost,
} from "../src/lib/upload-coordinator.js";

function makeFile(name = "a.txt"): File {
  return new File(["hello"], name, { type: "text/plain" });
}

function makeDom(): OverwriteAskDom {
  document.body.innerHTML = `
    <div data-testid="upload-canvas" tabindex="0"></div>
    <div data-testid="overwrite-ask" hidden>
      <button data-testid="overwrite-accept"></button>
      <button data-testid="overwrite-dismiss"></button>
    </div>`;
  return {
    overwriteAsk: document.querySelector<HTMLElement>('[data-testid="overwrite-ask"]'),
    acceptButton: document.querySelector<HTMLButtonElement>('[data-testid="overwrite-accept"]'),
    focusReturnTarget: document.querySelector<HTMLElement>('[data-testid="upload-canvas"]'),
  };
}

type HostMocks = UploadCoordinatorHost & {
  resolveGateSource: ReturnType<typeof vi.fn>;
  processFiles: ReturnType<typeof vi.fn>;
  processText: ReturnType<typeof vi.fn>;
  onUnexpectedError: ReturnType<typeof vi.fn>;
};

function makeHost(
  overrides: Partial<HostMocks> = {},
): HostMocks {
  return {
    resolveGateSource: vi.fn(async () => null),
    processFiles: vi.fn(async () => undefined),
    processText: vi.fn(async () => undefined),
    onUnexpectedError: vi.fn(),
    ...overrides,
  };
}

/** 宏任务排空：dispatch 起的 async 链（闸门往返 / 作业收尾）推到完成。 */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("upload-coordinator（防重入）", () => {
  let dom: OverwriteAskDom;

  beforeEach(() => {
    dom = makeDom();
  });

  it("闸门查询悬而未决期间的第二次 dispatch 同步拒绝（TOCTOU：置位先于任何 await）", async () => {
    let releaseGate: (source: "collect" | "import" | "upload" | null) => void = () =>
      undefined;
    const host = makeHost({
      resolveGateSource: vi.fn(
        () =>
          new Promise<"collect" | "import" | "upload" | null>((resolve) => {
            releaseGate = resolve;
          }),
      ),
    });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    coordinator.dispatch({ kind: "text", text: "hello" }); // 同步段二次输入：必须被拒

    releaseGate(null);
    await flush();

    expect(host.processFiles).toHaveBeenCalledTimes(1);
    expect(host.processText).not.toHaveBeenCalled();
  });

  it("作业完成后复位：busy 解除，后续 dispatch 可再次进入", async () => {
    const host = makeHost();
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();
    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();

    expect(host.resolveGateSource).toHaveBeenCalledTimes(2);
    expect(host.processFiles).toHaveBeenCalledTimes(2);
  });
});

describe("upload-coordinator（覆盖闸门）", () => {
  let dom: OverwriteAskDom;

  beforeEach(() => {
    dom = makeDom();
  });

  it("无驻留批（source=null）：放行，replacing=false", async () => {
    const host = makeHost({ resolveGateSource: vi.fn(async () => null) });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();

    expect(host.processFiles).toHaveBeenCalledWith([expect.any(File)], false);
    expect(dom.overwriteAsk?.hidden).toBe(true);
  });

  it("upload 驻留批：静默替换，replacing=true（确认卡内提示「已替换」由管线侧表达）", async () => {
    const host = makeHost({ resolveGateSource: vi.fn(async () => "upload") });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "text", text: "hello" });
    await flush();

    expect(host.processText).toHaveBeenCalledWith("hello", true);
    expect(dom.overwriteAsk?.hidden).toBe(true); // 不经确认条
  });

  it("collect 驻留批：拦下弹确认条，原料不执行，accept 按钮落焦", async () => {
    const host = makeHost({ resolveGateSource: vi.fn(async () => "collect") });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();

    expect(dom.overwriteAsk?.hidden).toBe(false);
    expect(document.activeElement).toBe(dom.acceptButton);
    expect(host.processFiles).not.toHaveBeenCalled();
    expect(coordinator.hasPendingAsk()).toBe(true);
  });

  it("import 驻留批：同 collect 拦下（两者同属需确认形态）", async () => {
    const host = makeHost({ resolveGateSource: vi.fn(async () => "import") });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();

    expect(dom.overwriteAsk?.hidden).toBe(false);
    expect(host.processFiles).not.toHaveBeenCalled();
  });

  it("闸门查询异常：防御性降级放行（不把 busy 卡死在上传中）", async () => {
    const host = makeHost({
      resolveGateSource: vi.fn(async () => {
        throw new Error("sw boom");
      }),
    });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();

    expect(host.processFiles).toHaveBeenCalledWith([expect.any(File)], false);
    expect(host.onUnexpectedError).not.toHaveBeenCalled(); // 闸门异常 ≠ 作业异常
  });
});

describe("upload-coordinator（覆盖确认条待决）", () => {
  let dom: OverwriteAskDom;

  beforeEach(() => {
    dom = makeDom();
  });

  it("accept：执行暂存原料（replacing=false），确认条收起，gate 不复查", async () => {
    const host = makeHost({ resolveGateSource: vi.fn(async () => "collect") });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile("b.md")] });
    await flush();
    coordinator.acceptPending();
    await flush();

    expect(host.processFiles).toHaveBeenCalledTimes(1);
    expect(host.processFiles).toHaveBeenCalledWith([expect.any(File)], false);
    expect(host.resolveGateSource).toHaveBeenCalledTimes(1); // accept 不复查闸门
    expect(dom.overwriteAsk?.hidden).toBe(true);
  });

  it("accept：收条但不复位 busy——作业进行中 dispatch 仍被拒，收尾后才放行", async () => {
    let releaseJob: () => void = () => undefined;
    const host = makeHost({
      // 仅首次查询返回 collect 驻留批（accept 不复查闸门），此后放行
      resolveGateSource: vi
        .fn<() => Promise<"collect" | null>>()
        .mockResolvedValueOnce("collect")
        .mockResolvedValue(null),
      processFiles: vi.fn(
        () => new Promise<void>((resolve) => { releaseJob = resolve; }),
      ),
    });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();
    coordinator.acceptPending(); // 收条，作业开始（挂起）

    coordinator.dispatch({ kind: "text", text: "hello" }); // 作业进行中：拒绝
    releaseJob();
    await flush();
    coordinator.dispatch({ kind: "text", text: "hello" }); // 收尾后：放行
    await flush();

    expect(host.processFiles).toHaveBeenCalledTimes(1);
    expect(host.processText).toHaveBeenCalledTimes(1);
  });

  it("accept：无待决原料时 no-op", async () => {
    const host = makeHost();
    const coordinator = createUploadCoordinator(dom, host);

    expect(() => coordinator.acceptPending()).not.toThrow();
    expect(host.processFiles).not.toHaveBeenCalled();
  });

  it("dismiss：丢弃暂存原料、确认条收起、busy 复位（后续 dispatch 直行）", async () => {
    const host = makeHost({
      // 仅首次查询返回 import 驻留批，此后放行
      resolveGateSource: vi
        .fn<() => Promise<"import" | null>>()
        .mockResolvedValueOnce("import")
        .mockResolvedValue(null),
    });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();
    coordinator.dismissPending();

    expect(host.processFiles).not.toHaveBeenCalled();
    expect(dom.overwriteAsk?.hidden).toBe(true);
    expect(coordinator.hasPendingAsk()).toBe(false);

    coordinator.dispatch({ kind: "text", text: "hello" });
    await flush();
    expect(host.processText).toHaveBeenCalledTimes(1); // busy 已复位
  });

  it("dismiss：确认条持焦时焦点回收画布；焦点在卡外时不抢", async () => {
    const host = makeHost({ resolveGateSource: vi.fn(async () => "collect") });
    const coordinator = createUploadCoordinator(dom, host);
    const canvas = dom.focusReturnTarget!;

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();
    coordinator.dismissPending();
    expect(document.activeElement).toBe(canvas); // accept 落焦 → dismiss 回收

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();
    canvas.focus();
    coordinator.dismissPending();
    expect(document.activeElement).toBe(canvas); // 焦点本在卡外：不另行挪动
  });

  it("collect 打断组合（sweeper #24）：hasPendingAsk 判定 → dismissPending 收条复位", async () => {
    const host = makeHost({ resolveGateSource: vi.fn(async () => "collect") });
    const coordinator = createUploadCoordinator(dom, host);

    expect(coordinator.hasPendingAsk()).toBe(false); // 空闲：collect 不触发收条
    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    expect(coordinator.hasPendingAsk()).toBe(false); // 闸门往返前：尚无暂存
    await flush();
    expect(coordinator.hasPendingAsk()).toBe(true);

    coordinator.dismissPending();
    expect(coordinator.hasPendingAsk()).toBe(false);
  });
});

describe("upload-coordinator（作业收尾与失败恢复）", () => {
  let dom: OverwriteAskDom;

  beforeEach(() => {
    dom = makeDom();
  });

  it("作业抛错：onUnexpectedError 一次，确认条收起，busy 复位（顶层兜底语义）", async () => {
    const host = makeHost({
      processFiles: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();

    expect(host.onUnexpectedError).toHaveBeenCalledTimes(1);
    expect(dom.overwriteAsk?.hidden).toBe(true);
    coordinator.dispatch({ kind: "files", files: [makeFile()] }); // busy 已复位
    await flush();
    expect(host.processFiles).toHaveBeenCalledTimes(2);
  });

  it("暂存作业被异常打断：确认条一并复位（收尾一律 hideAsk）", async () => {
    const host = makeHost({
      resolveGateSource: vi.fn(async () => "collect"),
      processFiles: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();
    coordinator.acceptPending();
    await flush();

    expect(host.onUnexpectedError).toHaveBeenCalledTimes(1);
    expect(dom.overwriteAsk?.hidden).toBe(true);
    expect(coordinator.hasPendingAsk()).toBe(false);
  });

  it("正常收尾：确认条复位为 hidden（从未显示过也归位）", async () => {
    const host = makeHost();
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "files", files: [makeFile()] });
    await flush();

    expect(dom.overwriteAsk?.hidden).toBe(true);
    expect(coordinator.hasPendingAsk()).toBe(false);
  });
});

describe("upload-coordinator（原料分派）", () => {
  let dom: OverwriteAskDom;

  beforeEach(() => {
    dom = makeDom();
  });

  it("drop：promise 空批 → 静默（不进管线），busy 复位", async () => {
    const host = makeHost();
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "drop", files: Promise.resolve([]) });
    await flush();

    expect(host.processFiles).not.toHaveBeenCalled();
    coordinator.dispatch({ kind: "text", text: "hello" }); // busy 已复位
    await flush();
    expect(host.processText).toHaveBeenCalledTimes(1);
  });

  it("drop：promise 有批 → 闸门后进 processFiles（await 放闸门之后）", async () => {
    const host = makeHost({ resolveGateSource: vi.fn(async () => "upload") });
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({
      kind: "drop",
      files: Promise.resolve([makeFile("c.txt")]),
    });
    await flush();

    expect(host.processFiles).toHaveBeenCalledWith([expect.any(File)], true);
  });

  it("picker：闸门放行前不开 picker；取消（null）静默", async () => {
    let releaseGate: (source: "collect" | null) => void = () => undefined;
    const host = makeHost({
      // 仅首次查询返回 collect 驻留批（由测试手动放行），此后放行
      resolveGateSource: vi
        .fn<() => Promise<"collect" | null>>()
        .mockImplementationOnce(
          () => new Promise<"collect" | null>((resolve) => { releaseGate = resolve; }),
        )
        .mockResolvedValue(null),
    });
    const open = vi.fn(async () => null);
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({ kind: "picker", open });
    expect(open).not.toHaveBeenCalled(); // 闸门未决：不开 picker

    releaseGate("collect");
    await flush();
    expect(open).not.toHaveBeenCalled(); // collect 驻留批：拦下弹确认条，不开 picker

    coordinator.dismissPending();
    await flush();
    coordinator.dispatch({ kind: "picker", open });
    await flush();
    expect(open).toHaveBeenCalledTimes(1); // 放行后才开
    expect(host.processFiles).not.toHaveBeenCalled(); // null = 取消：静默
  });

  it("picker：取到 File[] → processFiles", async () => {
    const host = makeHost();
    const coordinator = createUploadCoordinator(dom, host);

    coordinator.dispatch({
      kind: "picker",
      open: async () => [makeFile("d.txt")],
    });
    await flush();

    expect(host.processFiles).toHaveBeenCalledWith([expect.any(File)], false);
  });
});
