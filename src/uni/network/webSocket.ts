import { createSocketClient, socketSyncValue } from '../../shared/network/webSocketClient';
import type {
  WebSocketClient as CommonClient,
  WebSocketClientOptions as CommonOptions,
  WebSocketData,
} from '../../shared/network/webSocketTypes';

export { WebSocketClientError } from '../../shared/network/webSocketTypes';
export type {
  WebSocketClientState,
  WebSocketCloseInfo,
  WebSocketData,
  WebSocketErrorStage,
  WebSocketHeartbeatOptions,
  WebSocketMessageListener,
  WebSocketReconnectContext,
  WebSocketReconnectOptions,
  WebSocketStateChange,
  WebSocketTopicProtocol,
} from '../../shared/network/webSocketTypes';

export type WebSocketClient<Message = WebSocketData> = CommonClient<
  Message,
  WebSocketData,
  UniApp.SocketTask
>;

export type WebSocketClientOptions<Message = WebSocketData> = CommonOptions<Message> & {
  /** 平台允许的握手请求头，每次连接重新读取；H5 不能设置自定义握手头。 */
  header?: Record<string, string> | (() => Record<string, string> | undefined);
  protocols?: string[] | (() => string[] | undefined);
};

type DisposableSocketTask = UniApp.SocketTask & {
  offOpen?: (callback: Parameters<UniApp.SocketTask['onOpen']>[0]) => void;
  offMessage?: (callback: Parameters<UniApp.SocketTask['onMessage']>[0]) => void;
  offClose?: (callback: Parameters<UniApp.SocketTask['onClose']>[0]) => void;
  offError?: (callback: Parameters<UniApp.SocketTask['onError']>[0]) => void;
};

/** 使用独立 SocketTask，不使用会互相覆盖的全局 socket API。 */
export function createWebSocket<Message = WebSocketData>(
  options: WebSocketClientOptions<Message>,
): WebSocketClient<Message> {
  return createSocketClient(
    options,
    (url, handlers) => {
      if (typeof uni === 'undefined')
        throw new Error('uni.connectSocket is not supported in this environment');
      let stopped = false;
      let opened = false;
      let ended = false;
      const task = uni.connectSocket({
        url,
        multiple: true,
        header: socketSyncValue(
          typeof options.header === 'function' ? options.header() : options.header,
          'header',
        ),
        protocols: socketSyncValue(
          typeof options.protocols === 'function' ? options.protocols() : options.protocols,
          'protocols',
        ),
        // 显式传回调，避免 uni 的 Promise 化包装返回 Promise 而不是 SocketTask。
        complete() {},
        fail: (error) => handlers.error(error),
      }) as DisposableSocketTask;
      if (!task || typeof task.onOpen !== 'function')
        throw new Error('uni.connectSocket did not return a SocketTask');
      const detach = () => {
        // 各宿主对 off* 的支持不同，一项失败也必须继续解绑并关闭底层连接。
        for (const remove of [
          () => task.offOpen?.(onOpen),
          () => task.offMessage?.(onMessage),
          () => task.offClose?.(onClose),
          () => task.offError?.(onError),
        ]) {
          try {
            remove();
          } catch {
            /* stopped 已隔离事件，继续清理其余监听。 */
          }
        }
      };
      const onOpen: Parameters<UniApp.SocketTask['onOpen']>[0] = () => {
        opened = true;
        // 部分宿主无法在 CONNECTING 时真正关闭，迟到的打开事件必须立即关闭该任务。
        if (stopped) {
          task.close({ complete: detach });
          return;
        }
        handlers.open();
      };
      const onMessage: Parameters<UniApp.SocketTask['onMessage']>[0] = (event) => {
        if (!stopped) handlers.message(event.data);
      };
      const onError: Parameters<UniApp.SocketTask['onError']>[0] = (event) => {
        if (!stopped) handlers.error(event);
      };
      const onClose: Parameters<UniApp.SocketTask['onClose']>[0] = (event) => {
        ended = true;
        detach();
        if (!stopped) handlers.close({ code: event?.code, reason: event?.reason });
      };
      task.onOpen(onOpen);
      task.onMessage(onMessage);
      task.onError(onError);
      task.onClose(onClose);
      return {
        socket: task,
        send: (data) =>
          new Promise<void>((resolve, reject) =>
            task.send({ data, success: () => resolve(), fail: reject }),
          ),
        close() {
          stopped = true;
          if (ended) return;
          if (opened) detach();
          task.close({});
        },
      };
    },
    (data) => typeof data === 'string' || data instanceof ArrayBuffer,
  );
}
