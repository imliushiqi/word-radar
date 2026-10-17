/**
 * popup 生命周期端口（ADR-0003「待确认批次：关弹窗即清」）。
 *
 * 机制：popup boot 时 chrome.runtime.connect 建立一条按名长连接端口，SW 侧
 * 按名持有；端口断连（弹窗关闭/崩溃/页面导航）即清待确认批次。清批只认
 * 端口断连这一条信号——不用 pagehide 发 DISCARD（ADR-0003 已否决：卸载期
 * 的 sendMessage 投递不可靠），端口的生灭本身就是信号。
 *
 * SW 30s idle 被杀同样清空（批次只在内存）——两条死亡路径语义一致
 * （ADR-0003 Consequences）。已知有界角落：SW 在 popup 存活期内被 idle 杀掉
 * 后被后续消息唤醒时，popup 侧旧端口已随死去的 SW 断连且不会重连，此后的
 * 驻留批失去断连信号，只能等 SW 下次死亡清空——ADR 接受这种「最终清空」
 * 语义，不做重连补偿（重连会把「弹窗开着」变成 SW 保活开关，超出本决策面）。
 *
 * 双侧共用一份端口名常量与最小结构面：popup 侧 openPopupLifecyclePort 建连，
 * SW 侧 watchPopupLifecycle 按名过滤 + 断连回调（清批 + badge 联动由调用方
 * 接线，本模块不认识 pendingBatch）。
 */

/** 端口名：popup 建连与 SW 按名过滤共用，两层永不分歧（字面量被单测钉死）。 */
export const POPUP_LIFECYCLE_PORT = "popup-lifecycle";

/** 生命周期端口的最小结构面（chrome.runtime.Port 子集，单测可伪造）。 */
export interface LifecyclePort {
  name: string;
  onDisconnect: { addListener(listener: () => void): void };
}

/** onConnect 注册表的最小结构面（chrome.runtime.onConnect 子集）。 */
export interface OnConnectRegistry {
  addListener(callback: (port: LifecyclePort) => void): void;
}

/**
 * popup 侧：boot 建连生命周期端口。端口本身零消息往来——它的生灭就是信号。
 * connect 抛错（扩展上下文失效等）静默吞掉，不打断 popup boot：清批信号的
 * 缺失无额外损害（批次只在内存，SW 死亡同样清空）。
 */
export function openPopupLifecyclePort(): void {
  try {
    chrome.runtime.connect({ name: POPUP_LIFECYCLE_PORT });
  } catch {
    // SW 不可达 / 上下文失效：静默（同 sw-channel discardCollected 的吞错姿态）
  }
}

/**
 * SW 侧：监听 onConnect，按名过滤出 popup 生命周期端口，断连即回调。清批
 * 动作（badge 联动经 pendingBatch.onChange）由调用方接线，本模块只认端口；
 * 其他名字的端口（未来扩展内部长连接）不误清。
 */
export function watchPopupLifecycle(
  onConnect: OnConnectRegistry,
  onPopupDisconnect: () => void,
): void {
  onConnect.addListener((port) => {
    if (port.name !== POPUP_LIFECYCLE_PORT) return;
    port.onDisconnect.addListener(() => onPopupDisconnect());
  });
}
