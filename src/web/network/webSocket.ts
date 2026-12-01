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

export type WebSocketSendData = string | ArrayBuffer | ArrayBufferView | Blob;
export type WebSocketClient<Message = WebSocketData> = CommonClient<
  Message,
  WebSocketSendData,
  WebSocket
>;

export type WebSocketClientOptions<Message = WebSocketData> = CommonOptions<
  Message,
  WebSocketSendData
> & {
  /** 每次连接可重新读取子协议；浏览器不支持自定义握手请求头。 */
  protocols?: string | string[] | (() => string | string[] | undefined);
};

/** 创建独立的按需连接客户端；共享连接请复用同一实例，而不是重复调用工厂。 */
export function createWebSocket<Message = WebSocketData>(
  options: WebSocketClientOptions<Message>,
): WebSocketClient<Message> {
  return createSocketClient(
    options,
    (url, handlers) => {
      if (typeof WebSocket === 'undefined')
        throw new Error('WebSocket is not supported in this environment');
      const protocols = socketSyncValue(
        typeof options.protocols === 'function' ? options.protocols() : options.protocols,
        'protocols',
      );
      const socket = new WebSocket(url, protocols);
      socket.binaryType = 'arraybuffer';
      const onOpen = () => handlers.open();
      const onMessage = (event: MessageEvent<WebSocketData>) => handlers.message(event.data);
      const onError = (event: Event) => handlers.error(event);
      const onClose = (event: CloseEvent) =>
        handlers.close({ code: event.code, reason: event.reason, wasClean: event.wasClean });
      socket.addEventListener('open', onOpen);
      socket.addEventListener('message', onMessage);
      socket.addEventListener('error', onError);
      socket.addEventListener('close', onClose);
      return {
        socket,
        send: (data) => socket.send(data),
        close() {
          socket.removeEventListener('open', onOpen);
          socket.removeEventListener('message', onMessage);
          socket.removeEventListener('error', onError);
          socket.removeEventListener('close', onClose);
          if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)
            socket.close();
        },
      };
    },
    (data) =>
      typeof data === 'string' ||
      data instanceof ArrayBuffer ||
      ArrayBuffer.isView(data) ||
      (typeof Blob !== 'undefined' && data instanceof Blob),
  );
}
