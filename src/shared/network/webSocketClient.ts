import {
  WebSocketClientError,
  type WebSocketClient,
  type WebSocketClientOptions,
  type WebSocketClientState,
  type WebSocketCloseInfo,
  type WebSocketData,
  type WebSocketErrorStage,
  type WebSocketMessageListener,
  type WebSocketReconnectContext,
  type WebSocketStateChange,
} from './webSocketTypes';

/** 平台适配契约，不从公共入口导出。 */
export type WebSocketTransport<SendData, Socket = unknown> = {
  readonly socket?: Socket;
  send(data: SendData): void | Promise<void>;
  close(): void;
};

export type WebSocketTransportHandlers = {
  open(): void;
  message(data: WebSocketData): void;
  error(error: unknown): void;
  close(info: WebSocketCloseInfo): void;
};

type Registration<T> = { listener: T };
type PendingOperation = {
  resolve: () => void;
  reject: (error: WebSocketClientError) => void;
};
type Topic<Message> = {
  listeners: Set<Registration<WebSocketMessageListener<Message>>>;
  generation?: number;
};

function validNumber(value: number, name: string, allowZero = true, allowInfinity = false) {
  if (
    (allowInfinity && value === Infinity) ||
    (Number.isFinite(value) && value >= (allowZero ? 0 : 1))
  )
    return;
  throw new TypeError(`Invalid WebSocket ${name}`);
}

function validTimer(value: number, name: string, allowZero = true) {
  validNumber(value, name, allowZero);
  // 宿主计时器使用有符号 32 位延时，溢出会被压成极短间隔并导致重连风暴。
  if (value > 2 ** 31 - 1) throw new TypeError(`Invalid WebSocket ${name}`);
}

/** 同步协议不接受 Promise；同时消化误传异步回调的拒绝，避免全局未处理错误。 */
export function socketSyncValue<T>(value: T, name: string): T {
  if (value && typeof (value as unknown as PromiseLike<unknown>).then === 'function') {
    Promise.resolve(value).catch(() => {});
    throw new TypeError(`WebSocket ${name} must be synchronous`);
  }
  return value;
}

function syncBoolean(value: boolean, name: string) {
  socketSyncValue(value, name);
  if (typeof value !== 'boolean') throw new TypeError(`WebSocket ${name} must return a boolean`);
  return value;
}

/** 核心只管理连接与资源，平台差异由适配器提供，业务协议通过配置注入。 */
export function createSocketClient<Message, SendData, Socket = unknown>(
  options: WebSocketClientOptions<Message, SendData>,
  createTransport: (
    url: string,
    handlers: WebSocketTransportHandlers,
  ) => WebSocketTransport<SendData, Socket>,
  isSendData: (data: SendData) => boolean,
): WebSocketClient<Message, SendData, Socket> {
  const reconnect = typeof options.reconnect === 'object' ? options.reconnect : {};
  const maxRetries = options.reconnect === false ? 0 : (reconnect.maxRetries ?? 3);
  const retryDelay =
    reconnect.delay ??
    ((retry: number) => {
      const base = Math.min(1000 * 2 ** (retry - 1), 30000);
      return Math.min(30000, Math.round(base * (0.8 + Math.random() * 0.4)));
    });
  const stableTime = reconnect.stableTime ?? 5000;
  const connectionTimeout = options.connectionTimeout ?? 10000;
  const heartbeat = options.heartbeat;
  const interval = heartbeat?.interval ?? 30000;
  const pongTimeout = heartbeat?.timeout ?? 10000;
  validNumber(maxRetries, 'maxRetries', true, true);
  if (Number.isFinite(maxRetries) && !Number.isInteger(maxRetries))
    throw new TypeError('WebSocket maxRetries must be an integer');
  if (typeof retryDelay === 'number') validTimer(retryDelay, 'retry delay');
  validTimer(connectionTimeout, 'connectionTimeout');
  validTimer(stableTime, 'stableTime');
  if (heartbeat) {
    validTimer(interval, 'heartbeat interval', false);
    validTimer(pongTimeout, 'heartbeat timeout', false);
    if (heartbeat.timeout !== undefined && !heartbeat.isHeartbeatResponse)
      throw new TypeError('WebSocket heartbeat timeout requires isHeartbeatResponse');
  }

  let state: WebSocketClientState = 'idle';
  let closed = false;
  let lastError: WebSocketClientError | undefined;
  let generation = 0;
  let retry = 0;
  let retryStopped = false;
  let paused = false;
  let pinned = false;
  let connecting = false;
  let transport: WebSocketTransport<SendData, Socket> | undefined;
  let connectionTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
  let responseTimer: ReturnType<typeof setTimeout> | undefined;
  let openedAt: number | undefined;
  let awaitingResponse = false;
  const messages = new Set<Registration<WebSocketMessageListener<Message>>>();
  const topics = new Map<string, Topic<Message>>();
  const states = new Set<Registration<(change: WebSocketStateChange) => void | Promise<void>>>();
  const errors = new Set<Registration<(error: WebSocketClientError) => void | Promise<void>>>();
  const pendingConnections = new Set<PendingOperation>();
  const pendingSends = new Set<PendingOperation>();
  const needed = () => pinned || messages.size > 0 || topics.size > 0;
  const current = (id: number) => generation === id && !closed;
  const assertAlive = () => {
    if (closed) throw new Error('WebSocket client has been closed');
  };

  // 观察回调与业务交付分开处理，观察者异常不能触发递归报错或破坏资源清理。
  function observe<T>(listener: (value: T) => void | Promise<void>, value: T) {
    try {
      Promise.resolve(listener(value)).catch(() => {});
    } catch {
      /* 观察失败不改变连接结果。 */
    }
  }
  function notifyError(error: WebSocketClientError) {
    lastError = error;
    for (const item of [...errors]) if (errors.has(item)) observe(item.listener, error);
  }
  function report(stage: WebSocketErrorStage, message: string, cause?: unknown) {
    const error = new WebSocketClientError(message, stage, cause);
    notifyError(error);
    return error;
  }
  function settleOperation(
    operations: Set<PendingOperation>,
    operation: PendingOperation,
    error?: WebSocketClientError,
  ) {
    if (!operations.delete(operation)) return;
    if (error) operation.reject(error);
    else operation.resolve();
  }
  function settleOperations(operations: Set<PendingOperation>, error?: WebSocketClientError) {
    for (const operation of [...operations]) settleOperation(operations, operation, error);
  }
  function setState(next: WebSocketClientState, context: Partial<WebSocketReconnectContext> = {}) {
    const id = generation;
    state = next;
    const change = { state: next, retry, ...context };
    for (const item of [...states]) {
      if (state !== next || generation !== id) break;
      if (states.has(item)) observe(item.listener, change);
    }
  }
  function stopNetwork(error?: WebSocketClientError) {
    // 先隔离旧代，再关闭传输，迟到的 open/close、异步 URL 和发送失败均不得复活旧连接。
    const stopped = ++generation;
    connecting = false;
    clearTimeout(connectionTimer);
    clearTimeout(retryTimer);
    clearTimeout(heartbeatTimer);
    clearTimeout(responseTimer);
    // 在断开时判断稳定期，避免为每次重连成功额外创建计时器。
    if (openedAt !== undefined && Date.now() - openedAt >= stableTime) retry = 0;
    openedAt = undefined;
    connectionTimer = retryTimer = heartbeatTimer = responseTimer = undefined;
    awaitingResponse = false;
    const previous = transport;
    transport = undefined;
    if (pendingConnections.size)
      settleOperations(
        pendingConnections,
        error ?? new WebSocketClientError('WebSocket connection attempt cancelled', 'connect'),
      );
    if (pendingSends.size)
      settleOperations(
        pendingSends,
        error ?? new WebSocketClientError('WebSocket send cancelled', 'send'),
      );
    try {
      previous?.close();
    } catch (cause) {
      report('transport', 'Failed to close WebSocket', cause);
    }
    return stopped;
  }
  function idleIfUnused() {
    if (needed() || closed) return;
    const stopped = stopNetwork();
    if (!current(stopped)) return;
    retry = 0;
    retryStopped = false;
    setState(paused ? 'closed' : 'idle');
  }
  function failure(id: number, error?: WebSocketClientError, close?: WebSocketCloseInfo) {
    if (!current(id)) return;
    // 失败处理期间先阻止订阅触发连接，避免错误回调绕过重连策略；显式连接仍可恢复。
    retryStopped = true;
    const stopped = stopNetwork(
      error ?? new WebSocketClientError('WebSocket connection closed', 'transport', close),
    );
    if (!current(stopped)) return;
    if (error) notifyError(error);
    if (!current(stopped)) return;
    const context = { retry: retry + 1, ...(error ? { error } : {}), ...(close ? { close } : {}) };
    let delay = 0;
    let allowed = !paused && needed() && retry < maxRetries;
    try {
      if (allowed && reconnect.shouldAutoReconnect)
        allowed = syncBoolean(reconnect.shouldAutoReconnect(context), 'shouldAutoReconnect');
      if (!current(stopped)) return;
      if (allowed) {
        delay = socketSyncValue(
          typeof retryDelay === 'function' ? retryDelay(context.retry) : retryDelay,
          'retry delay',
        );
        validTimer(delay, 'retry delay');
      }
    } catch (cause) {
      allowed = false;
      if (current(stopped)) report('connect', 'WebSocket reconnect policy failed', cause);
    }
    if (!current(stopped)) return;
    if (!allowed) {
      retryStopped = true;
      setState('closed', { ...context, retry });
      return;
    }
    retry++;
    // 先安排重试，避免状态回调新增监听时绕过等待时间；回调关闭连接时会清理此定时器。
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      start(true);
    }, delay);
    retryStopped = false;
    setState('reconnecting', context);
  }
  function transmit(data: SendData, id = generation, operation?: PendingOperation) {
    if (!current(id) || state !== 'open' || !transport || paused) {
      if (operation)
        settleOperation(
          pendingSends,
          operation,
          new WebSocketClientError('WebSocket is not open', 'send'),
        );
      return false;
    }
    try {
      socketSyncValue(data, 'send data');
      if (!isSendData(data)) throw new TypeError('Unsupported WebSocket data');
    } catch (cause) {
      const error = new WebSocketClientError(
        'WebSocket data must be a supported string or binary value',
        'send',
        cause,
      );
      if (operation) settleOperation(pendingSends, operation, error);
      if (current(id)) notifyError(error);
      return false;
    }
    try {
      const pending = transport.send(data);
      if (pending)
        Promise.resolve(pending).then(
          () => {
            if (operation) settleOperation(pendingSends, operation);
          },
          (cause) => {
            const error = new WebSocketClientError('WebSocket send failed', 'transport', cause);
            if (operation) settleOperation(pendingSends, operation, error);
            failure(id, error);
          },
        );
      else if (operation) settleOperation(pendingSends, operation);
      return true;
    } catch (cause) {
      const error = new WebSocketClientError('WebSocket send failed', 'transport', cause);
      if (operation) settleOperation(pendingSends, operation, error);
      failure(id, error);
      return false;
    }
  }
  function sendTopic(topic: string, entry: Topic<Message>, id: number) {
    if (!options.topics || entry.generation === id || !current(id) || topics.get(topic) !== entry)
      return;
    try {
      const data = socketSyncValue(options.topics.subscribe(topic), 'topic subscribe');
      if (!current(id) || topics.get(topic) !== entry) return;
      // 先标记，避免同步传输回调重新订阅同一主题；发送失败则允许显式再次尝试。
      entry.generation = id;
      if (!transmit(data, id) && current(id)) entry.generation = undefined;
    } catch (cause) {
      if (current(id)) report('protocol', 'WebSocket topic subscription encoding failed', cause);
    }
  }
  function scheduleHeartbeat(id: number) {
    if (!heartbeat || !current(id) || state !== 'open') return;
    clearTimeout(heartbeatTimer);
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = undefined;
      if (!current(id) || state !== 'open') return;
      let data: SendData;
      try {
        data = socketSyncValue(
          typeof heartbeat.message === 'function'
            ? (heartbeat.message as () => SendData)()
            : heartbeat.message,
          'heartbeat message',
        );
      } catch (cause) {
        if (current(id)) report('heartbeat', 'WebSocket heartbeat encoding failed', cause);
        return;
      }
      if (!current(id)) return;
      if (heartbeat.isHeartbeatResponse) {
        awaitingResponse = true;
        responseTimer = setTimeout(
          () => failure(id, new WebSocketClientError('WebSocket heartbeat timed out', 'heartbeat')),
          pongTimeout,
        );
      }
      if (!transmit(data, id)) {
        if (current(id)) {
          clearTimeout(responseTimer);
          awaitingResponse = false;
        }
        return;
      }
      if (!heartbeat.isHeartbeatResponse) scheduleHeartbeat(id);
    }, interval);
  }
  function deliver(id: number, data: WebSocketData) {
    if (!current(id) || state !== 'open') return;
    try {
      const isHeartbeatResponse = heartbeat?.isHeartbeatResponse
        ? syncBoolean(heartbeat.isHeartbeatResponse(data), 'heartbeat isHeartbeatResponse')
        : false;
      if (!current(id)) return;
      if (isHeartbeatResponse) {
        if (awaitingResponse) {
          awaitingResponse = false;
          clearTimeout(responseTimer);
          scheduleHeartbeat(id);
        }
        return;
      }
    } catch (cause) {
      if (current(id)) report('heartbeat', 'WebSocket heartbeat response check failed', cause);
    }
    if (!current(id)) return;
    let message: Message | undefined;
    try {
      message = socketSyncValue(
        options.decode ? options.decode(data) : (data as Message),
        'decode',
      );
    } catch (cause) {
      if (current(id)) report('decode', 'WebSocket message decoding failed', cause);
      return;
    }
    if (message === undefined || !current(id)) return;
    let topic: string | undefined;
    try {
      topic = socketSyncValue(options.topics?.getTopic(message), 'getTopic');
      if (topic !== undefined && typeof topic !== 'string')
        throw new TypeError('WebSocket getTopic must return a string or undefined');
    } catch (cause) {
      if (current(id)) report('protocol', 'WebSocket message topic lookup failed', cause);
    }
    const topicListeners = topic === undefined ? undefined : topics.get(topic)?.listeners;
    for (const item of [...messages, ...(topicListeners || [])]) {
      if (!current(id)) break;
      if (!messages.has(item) && !topicListeners?.has(item)) continue;
      try {
        Promise.resolve(item.listener(message)).catch((cause) => {
          if (current(id)) report('listener', 'WebSocket message listener failed', cause);
        });
      } catch (cause) {
        if (current(id)) report('listener', 'WebSocket message listener failed', cause);
      }
    }
  }
  function opened(id: number) {
    if (!current(id)) return;
    connecting = false;
    clearTimeout(connectionTimer);
    openedAt = Date.now();
    if (stableTime === 0) retry = 0;
    retryStopped = false;
    lastError = undefined;
    settleOperations(pendingConnections);
    setState('open');
    if (!current(id)) return;
    for (const [topic, entry] of topics) sendTopic(topic, entry, id);
    scheduleHeartbeat(id);
  }
  function start(isRetry = false) {
    if (
      closed ||
      paused ||
      retryStopped ||
      !needed() ||
      connecting ||
      transport ||
      retryTimer !== undefined
    )
      return;
    const id = ++generation;
    connecting = true;
    setState(isRetry ? 'reconnecting' : 'connecting');
    if (!current(id) || paused) return;
    if (connectionTimeout > 0)
      connectionTimer = setTimeout(
        () => failure(id, new WebSocketClientError('WebSocket connection timed out', 'timeout')),
        connectionTimeout,
      );
    const prepare = async () => {
      try {
        const url = typeof options.url === 'function' ? await options.url() : options.url;
        if (!current(id)) return;
        if (!url) {
          const stopped = stopNetwork(new WebSocketClientError('WebSocket URL is empty', 'connect'));
          if (!current(stopped)) return;
          retryStopped = true;
          setState('closed');
          return;
        }
        let earlyOpen = false;
        const socket = createTransport(url, {
          open: () => {
            if (current(id)) {
              if (transport) opened(id);
              else earlyOpen = true;
            }
          },
          message: (data) => deliver(id, data),
          error: (cause) =>
            failure(id, new WebSocketClientError('WebSocket transport failed', 'transport', cause)),
          close: (info) => failure(id, undefined, info),
        });
        if (!current(id)) {
          socket.close();
          return;
        }
        transport = socket;
        if (earlyOpen) opened(id);
      } catch (cause) {
        failure(id, new WebSocketClientError('WebSocket connection failed', 'connect', cause));
      }
    };
    prepare();
  }
  function clearSubscriptions() {
    messages.clear();
    for (const entry of topics.values()) entry.listeners.clear();
    topics.clear();
  }
  function register<T>(set: Set<Registration<T>>, listener: T) {
    assertAlive();
    const item = { listener };
    set.add(item);
    return () => {
      set.delete(item);
    };
  }
  function connect() {
    assertAlive();
    pinned = true;
    paused = false;
    retryStopped = false;
    retry = 0;
    start();
  }

  return {
    get socket() {
      return transport?.socket ?? null;
    },
    get state() {
      return state;
    },
    get lastError() {
      return lastError;
    },
    connect,
    connectAsync() {
      return new Promise<void>((resolve, reject) => {
        assertAlive();
        const operation = { resolve, reject };
        pendingConnections.add(operation);
        connect();
        if (state === 'open') settleOperation(pendingConnections, operation);
      });
    },
    reconnect() {
      assertAlive();
      const stopped = stopNetwork();
      if (!current(stopped)) return;
      paused = false;
      retryStopped = false;
      retry = 0;
      if (needed()) start();
      else setState('idle');
    },
    pause() {
      if (closed) return;
      paused = true;
      pinned = false;
      const stopped = stopNetwork();
      if (current(stopped)) setState('closed');
    },
    close() {
      if (closed) return;
      closed = true;
      paused = true;
      pinned = false;
      clearSubscriptions();
      stopNetwork();
      setState('closed');
      states.clear();
      errors.clear();
    },
    send(data) {
      assertAlive();
      return transmit(data);
    },
    sendAsync(data) {
      return new Promise<void>((resolve, reject) => {
        assertAlive();
        const operation = { resolve, reject };
        pendingSends.add(operation);
        transmit(data, generation, operation);
      });
    },
    onMessage(listener) {
      const remove = register(messages, listener);
      start();
      return () => {
        remove();
        idleIfUnused();
      };
    },
    subscribe(topic, listener) {
      assertAlive();
      if (!options.topics) throw new TypeError('WebSocket subscribe requires a topics protocol');
      let entry = topics.get(topic);
      if (!entry) {
        entry = { listeners: new Set() };
        topics.set(topic, entry);
      }
      const owned = entry;
      const item = { listener };
      owned.listeners.add(item);
      if (state === 'open' && !paused) sendTopic(topic, owned, generation);
      start();
      return () => {
        if (topics.get(topic) !== owned || !owned.listeners.delete(item) || owned.listeners.size)
          return;
        topics.delete(topic);
        if (owned.generation === generation && state === 'open' && !paused) {
          const id = generation;
          try {
            const data = socketSyncValue(options.topics!.unsubscribe(topic), 'topic unsubscribe');
            transmit(data, id);
          } catch (cause) {
            if (current(id))
              report('protocol', 'WebSocket topic unsubscription encoding failed', cause);
          }
        }
        idleIfUnused();
      };
    },
    onStateChange: (listener) => register(states, listener),
    onError: (listener) => register(errors, listener),
  };
}
