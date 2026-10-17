/**
 * 上传编排状态机 module（issue #54）：五个手势入口（画布点击 / Enter、
 * 拖放、粘贴文件 / 文本、选目录）汇入 dispatch，「一次上传作业」的三态
 * 生命周期（空闲 → 上传中 → 覆盖确认待决）收进单个闭包——此前由 popup.ts
 * 的模块级可变变量（isUploading / pendingOverwriteJob）承载，状态转换散在
 * 5 个函数 + 3 组监听器，不变量全靠注释承载（#54 code-review TOCTOU 修复
 * 50613bc 的落点）。
 *
 * 关键不变量（随迁移固化，单测钉死）：
 * - 防重入必须同步前置：dispatch 在任何 await 之前完成检查 + 置位——闸门
 *   查询是 async 往返，先 await 再置位会让往返窗口内的快速二次输入双双
 *   放行（TOCTOU）；
 * - 入参是「已摘取的原料」（UploadSource）：DataTransfer / clipboardData
 *   在类型上不可入境——drag data store 与剪贴板保护态约束（事件处理让出
 *   事件循环后失效）由 popup 监听器同步段摘取承载，这里只接收摘取结果
 *   （或同步起链的 promise）；
 * - accept 路径不复位防重入（上传仍在进行），收尾（run 的 finally）一律
 *   收确认条 + 复位；dismiss / Esc / collect 打断走 dismissPending 复位；
 * - 覆盖闸门判定依据 SW 会话内驻留真相（resolveGateSource，issue #54
 *   Wave D；ADR-0003 后批次不跨弹窗存活，闸门为单会话语义）：
 *   无驻留批放行；upload 驻留批静默替换（replacing）；collect/import 驻留
 *   批拦下弹内联确认条；查询失败防御性降级放行——任何异常路径都不会把
 *   状态机卡死在上传中。
 *
 * DOM 操作经 OverwriteAskDom 注入（jsdom 可换），上传管线本体（processFiles /
 * processText）与意外异常反馈经 UploadCoordinatorHost 注入——popup 仍是
 * 管线实现方，这里只管状态机与确认条。dragDepth 拖放高亮计数是纯视图
 * 状态，留在 popup。
 */
import type { BatchSource } from "./messages.js";

/**
 * 五手势入口的「已摘取原料」：
 * - files：粘贴文件通道（监听器同步摘下的 File 快照，已过空输入守卫）；
 * - drop：拖放通道（collectDroppedFiles 在监听器同步段起链的 promise——
 *   防重入同样必须在事件同步段置位，故 promise 传入、await 放闸门之后）；
 * - text：粘贴文本通道（监听器同步摘下的纯文本，已 trim）；
 * - picker：点画布多选 / 选目录（原料尚未就绪，闸门放行后由 open 开
 *   picker 取料；null = 取消 / 空目录等静默路径，语义归 open 自行判定）。
 * 类型上禁止把 DataTransfer 传进来——「同步摘取」约束从注释升级为接口事实。
 */
export type UploadSource =
  | { kind: "files"; files: readonly File[] }
  | { kind: "drop"; files: Promise<File[]> }
  | { kind: "text"; text: string }
  | { kind: "picker"; open: () => Promise<readonly File[] | null> };

/** 覆盖确认条的 DOM 注入面（hidden 切换 / accept 落焦 / 焦点回收）。 */
export interface OverwriteAskDom {
  /** 确认条容器（hidden 属性切换显隐）。 */
  overwriteAsk: HTMLElement | null;
  /** 确认条「继续上传」按钮：确认条浮现时落焦。 */
  acceptButton: HTMLButtonElement | null;
  /** 确认条关闭时的焦点回收目标（上传画布，同确认卡收起先例）。 */
  focusReturnTarget: HTMLElement | null;
}

/** 上传管线与宿主反馈的注入面（popup 实现）。 */
export interface UploadCoordinatorHost {
  /**
   * 覆盖闸门的会话内驻留真相查询（SW getBatchState；畸形 / 抛错已在
   * sw-channel 降级 null。ADR-0003 后批次不跨弹窗存活，闸门为单会话语义）。
   * coordinator 派生判定：null 放行；"upload" replacing；
   * "collect" / "import" 拦下弹确认条。
   */
  resolveGateSource(): Promise<BatchSource | null>;
  /** File[] 闸门管线（白名单过滤 + 双上限 + 读取 + SW 合并提取）。 */
  processFiles(files: readonly File[], replacing: boolean): Promise<void>;
  /** 粘贴文本管线（UPLOAD_TEXT 直进 SW 文本提取）。 */
  processText(text: string, replacing: boolean): Promise<void>;
  /** 作业意外异常的用户反馈（popup：状态行 error 态）。 */
  onUnexpectedError(): void;
}

export interface UploadCoordinator {
  /**
   * 五手势统一入口：防重入（同步前置）→ 覆盖闸门 →
   * - 放行：立即执行（replacing 随闸门注入）；
   * - collect/import 驻留批：暂存原料并显示内联确认条。
   * busy 期间同步拒绝（静默返回，与原 isUploading 语义一致）。
   */
  dispatch(source: UploadSource): void;
  /** 确认条「继续上传」：执行暂存原料（replacing=false）；收条但不复位防重入。 */
  acceptPending(): void;
  /** 确认条「取消」/ Esc / collect 打断共用：丢弃暂存原料并复位防重入。 */
  dismissPending(): void;
  /** 覆盖确认条是否待决（collect 打断的判断依据，sweeper #24）。 */
  hasPendingAsk(): boolean;
}

export function createUploadCoordinator(
  dom: OverwriteAskDom,
  host: UploadCoordinatorHost,
): UploadCoordinator {
  // 三态合一的忙标志：上传进行中 / 确认条待决均置位（原 popup isUploading）
  let busy = false;
  // 确认条待决时暂存的原料（原 pendingOverwriteJob 闭包作业的原料化形态）；
  // accept 后以 replacing=false 执行——需要确认的必然是 collect/import
  // 驻留批，不存在「替换上传批」的确认形态
  let pending: UploadSource | null = null;

  /** 关确认条并复位防重入（dismiss / Esc / 上传收尾共用）。 */
  const hideAsk = (): void => {
    const hadFocus = dom.overwriteAsk?.contains(document.activeElement) ?? false;
    pending = null;
    if (dom.overwriteAsk) dom.overwriteAsk.hidden = true;
    busy = false; // 复位防重入：accept 路径不经此函数（自行保持置位到作业收尾）
    if (hadFocus) dom.focusReturnTarget?.focus(); // 焦点回收：回到上传入口（同确认卡收起先例）
  };

  /** 原料 → 管线分派；取消 / 空批的静默语义随原料形态（与原五个 perform* 一致）。 */
  const execute = async (source: UploadSource, replacing: boolean): Promise<void> => {
    switch (source.kind) {
      case "files":
        await host.processFiles(source.files, replacing);
        return;
      case "drop": {
        const files = await source.files;
        if (files.length === 0) return; // 拖入的既无文件也无 entry：静默
        await host.processFiles(files, replacing);
        return;
      }
      case "text":
        await host.processText(source.text, replacing);
        return;
      case "picker": {
        const picked = await source.open();
        if (picked === null) return; // 取消 / 空目录等静默路径（语义归 open 判定）
        await host.processFiles(picked, replacing);
        return;
      }
    }
  };

  /**
   * 作业包装（原 withUploadGuard）：busy 置位 + 三入口统一顶层兜底（意外
   * 异常不再变成 void 调用的 unhandled rejection、用户零反馈）+ 收尾一律
   * 复位确认条（上传开始后确认条必须隐藏；暂存作业被异常打断时一并复位）。
   */
  const run = async (source: UploadSource, replacing: boolean): Promise<void> => {
    busy = true;
    try {
      await execute(source, replacing);
    } catch {
      host.onUnexpectedError();
    } finally {
      hideAsk();
      busy = false;
    }
  };

  /**
   * 防重入置位后的闸门判定与分流（原 dispatchUpload 的 async 后段）。判定
   * 依据 SW 驻留真相（决议 A5 / Wave D）；查询防御性 catch 兜底（getBatchState
   * 畸形 / 抛错已降级 null，此处再兜一层），保证任何异常路径都不会把 busy
   * 卡死在 true。
   */
  const gateThenRun = async (source: UploadSource): Promise<void> => {
    const gateSource = await host.resolveGateSource().catch(() => null);
    if (gateSource === "collect" || gateSource === "import") {
      // 拦截：不执行上传，暂存原料并显示内联确认条（accept 按钮落焦）
      pending = source;
      busy = true;
      if (dom.overwriteAsk) dom.overwriteAsk.hidden = false;
      dom.acceptButton?.focus();
      return;
    }
    await run(source, gateSource === "upload"); // upload 驻留批：静默替换
  };

  return {
    dispatch(source: UploadSource): void {
      if (busy) return; // 上传进行中 / 确认条待决：防重入（同步前置，TOCTOU）
      busy = true;
      void gateThenRun(source);
    },

    acceptPending(): void {
      const source = pending;
      if (!source) return;
      // 收条但不复位 busy：上传仍在进行，作业的 run finally 复位
      pending = null;
      if (dom.overwriteAsk) dom.overwriteAsk.hidden = true;
      void run(source, false);
    },

    dismissPending(): void {
      hideAsk(); // 丢弃本次输入：什么都不发生
    },

    hasPendingAsk(): boolean {
      return pending !== null;
    },
  };
}
