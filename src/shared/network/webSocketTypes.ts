/** 收到的原始消息，不自动解析 JSON。 */
export type WebSocketData = string | ArrayBuffer;

export type WebSocketClientState =
  | 'idle'
  | 'connecting'
  | 'open'
  | 'reconnecting'
  | 'closed';

export type WebSocketErrorStage =
  | 'connect'
  | 'transport'
  | 'timeout'
  | 'heartbeat'
  | 'decode'
  | 'protocol'
  | 'send'
  | 'listener';

/** 客户端错误；stage 表示出错环节，cause 保留原始错误。 */
export class WebSocketClientError extends Error {
  constructor(
    message: string,
    readonly stage: WebSocketErrorStage,
    readonly cause?: unknown,
  ) {
    // 产物面向 ES2015，显式保存原因，避免依赖较新的 ErrorOptions 支持。
    super(message);
    this.name = 'WebSocketClientError';
  }
}

/** 浏览器握手失败通常没有可供业务判断的 HTTP 状态。 */
export type WebSocketCloseInfo = {
  /** 连接关闭码，由运行环境或服务端提供。 */
  code?: number;
  /** 连接关闭的原因。 */
  reason?: string;
  /** 连接是否正常关闭，由运行环境提供。 */
  wasClean?: boolean;
};

export type WebSocketReconnectContext = {
  /** 即将进行第几次重试，从 1 开始，不包括首次连接。 */
  retry: number;
  /** 本次断开的信息；连接失败时可能没有。 */
  close?: WebSocketCloseInfo;
  /** 本次连接失败的错误；正常关闭时可能没有。 */
  error?: WebSocketClientError;
};

/** 状态通知；retry 为当前重试计数，首次连接为 0，连接稳定后重新计数。 */
export type WebSocketStateChange = WebSocketReconnectContext & {
  /** 当前连接状态。 */
  state: WebSocketClientState;
};

export type WebSocketReconnectOptions = {
  /** 最多重试几次，默认 3；Infinity 表示不限次数，连接稳定后重新计数。 */
  maxRetries?: number;
  /** 等待毫秒数或按重试序号（从 1 开始）返回毫秒数的函数。默认从 1 秒起指数退避，带 ±20% 抖动，最长 30 秒。 */
  delay?: number | ((retry: number) => number);
  /** 连接持续打开多久后重置重试次数，默认 5000 毫秒；0 表示打开即重置。 */
  stableTime?: number;
  /**
   * 本次是否自动重连，须同步返回 true（允许）或 false（停止本轮重试），默认允许。
   * 仅在仍需连接、未暂停且还有重试次数时调用；例如被踢下线时返回 false。
   */
  shouldAutoReconnect?: (context: WebSocketReconnectContext) => boolean;
};

export type WebSocketHeartbeatOptions<SendData = WebSocketData> = {
  /** 发给服务端的心跳消息，须符合服务端约定；可传函数每次生成，不自动转成 JSON。 */
  message: SendData | (() => SendData);
  /** 心跳发送间隔，单位毫秒，默认 30000（30 秒）；等待应答时，从收到应答后重新计时。 */
  interval?: number;
  /**
   * 在 decode 前判断原始消息是否为心跳应答，须同步返回布尔值，如 (data) => data === 'ALIVE'。
   * true 结束应答等待，不再交给 decode 或业务监听；false 继续业务处理，不结束等待。
   * 配置后等待应答，超时按重连策略处理；不配置时只定时发送心跳。
   */
  isHeartbeatResponse?: (data: WebSocketData) => boolean;
  /** 等待心跳应答的时限，单位毫秒，默认 10000（10 秒）；设置此项须同时提供 isHeartbeatResponse。 */
  timeout?: number;
};

export type WebSocketTopicProtocol<Message, SendData = WebSocketData> = {
  /** 从解码后的消息中取出主题；返回 undefined 时只交给 onMessage。 */
  getTopic: (message: Message) => string | undefined;
  /** 同步生成发给服务端的订阅消息，须返回可直接发送的数据，不自动转成 JSON。 */
  subscribe: (topic: string) => SendData;
  /** 同步生成发给服务端的取消订阅消息，返回格式同 subscribe。 */
  unsubscribe: (topic: string) => SendData;
};

export type WebSocketMessageListener<Message> = (message: Message) => void | Promise<void>;

export type WebSocketClientOptions<Message = WebSocketData, SendData = WebSocketData> = {
  /** 连接地址或获取地址的函数，每次连接重新读取；返回空值时等待应用调用 connect/reconnect。 */
  url: string | (() => string | null | undefined | Promise<string | null | undefined>);
  /** 同步转换收到的消息，默认原样返回；返回 undefined 丢弃消息，抛错时通知 onError。 */
  decode?: (data: WebSocketData) => Message | undefined;
  /** 自动重连配置，false 关闭；默认最多重试 3 次，指数退避并带随机抖动。 */
  reconnect?: boolean | WebSocketReconnectOptions;
  /** 获取地址和建立连接的总时限，单位毫秒，默认 10000（10 秒），0 表示不限时。 */
  connectionTimeout?: number;
  /** 心跳配置，默认关闭，需服务端支持对应消息。 */
  heartbeat?: WebSocketHeartbeatOptions<SendData>;
  /** 主题订阅规则；使用 subscribe 前必须配置，需服务端支持。 */
  topics?: WebSocketTopicProtocol<Message, SendData>;
};

export type WebSocketClient<
  Message = WebSocketData,
  SendData = WebSocketData,
  Socket = unknown,
> = {
  /** 当前底层连接对象；未创建、暂停或断开后为 null，重连后更换，请按需读取。 */
  readonly socket: Socket | null;
  /** 当前连接状态。 */
  readonly state: WebSocketClientState;
  /** 最近一次错误，尚无错误时为 undefined。 */
  readonly lastError: WebSocketClientError | undefined;
  /** 主动连接并保持，即使没有监听也不自动断开，直到调用 pause 或 close。 */
  connect(): void;
  /** 主动连接并保持，等待本次连接打开；失败、超时或被暂停/关闭/重连取消时拒绝。 */
  connectAsync(): Promise<void>;
  /** 断开旧连接，重新读取地址并连接；没有监听且未主动保持连接时不连接。 */
  reconnect(): void;
  /** 暂停连接和重试，保留消息和主题监听；connect/reconnect 恢复连接。 */
  pause(): void;
  /** 关闭连接并清空所有监听，此实例不可再用；再次使用需创建新实例，旧取消函数仍可调用。 */
  close(): void;
  /** 发送消息，不缓存；未连接或未接受发送时返回 false，true 不代表服务端已收到。 */
  send(data: SendData): boolean;
  /** 等待本次发送结果，失败或连接被取消时拒绝；成功不代表服务端已收到，不自动等待连接或重发。 */
  sendAsync(data: SendData): Promise<void>;
  /** 监听所有解码后的业务消息，返回取消函数；首次监听自动连接，无人监听时自动断开（主动保持连接除外）。 */
  onMessage(listener: WebSocketMessageListener<Message>): () => void;
  /** 监听指定主题，返回取消函数；同主题只向服务端订阅一次，最后一个监听取消时退订，须先配置 topics。 */
  subscribe(topic: string, listener: WebSocketMessageListener<Message>): () => void;
  /** 监听连接状态，返回取消函数；不触发或保持连接，回调报错不影响连接。 */
  onStateChange(listener: (change: WebSocketStateChange) => void | Promise<void>): () => void;
  /** 监听错误，返回取消函数；不触发或保持连接，回调报错不影响连接。 */
  onError(listener: (error: WebSocketClientError) => void | Promise<void>): () => void;
};
