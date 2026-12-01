import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createWebSocket } from '../../src/uni/network/webSocket';
import type { WebSocketData } from '../../src/shared/network/webSocketTypes';

class Task {
  opened = false;
  failSend = false;
  openHandler?: () => void;
  messageHandler?: (event: { data: WebSocketData }) => void;
  errorHandler?: (error: unknown) => void;
  closeHandler?: (event: { code: number; reason: string }) => void;
  onOpen = vi.fn((callback: () => void) => {
    this.openHandler = callback;
  });
  onMessage = vi.fn((callback: (event: { data: WebSocketData }) => void) => {
    this.messageHandler = callback;
  });
  onError = vi.fn((callback: (error: unknown) => void) => {
    this.errorHandler = callback;
  });
  onClose = vi.fn((callback: (event: { code: number; reason: string }) => void) => {
    this.closeHandler = callback;
  });
  offOpen = vi.fn(() => {
    this.openHandler = undefined;
  });
  offMessage = vi.fn(() => {
    this.messageHandler = undefined;
  });
  offError = vi.fn(() => {
    this.errorHandler = undefined;
  });
  offClose = vi.fn(() => {
    this.closeHandler = undefined;
  });
  send = vi.fn((options: UniApp.SendSocketMessageOptions) => {
    queueMicrotask(() =>
      this.failSend
        ? options.fail?.({ errMsg: 'send failed' })
        : options.success?.({ errMsg: 'ok' }),
    );
  });
  close = vi.fn((options: UniApp.CloseSocketOptions) => {
    if (this.opened) this.closeHandler?.({ code: 1000, reason: 'closed' });
    options.complete?.({ errMsg: 'ok' });
  });
  open() {
    this.opened = true;
    this.openHandler?.();
  }
}

describe('uni createWebSocket', () => {
  let tasks: Task[];
  let connect: Mock;
  const cleanup: Array<() => void> = [];
  beforeEach(() => {
    vi.useFakeTimers();
    tasks = [];
    connect = vi.fn(() => {
      const task = new Task();
      tasks.push(task);
      return task;
    });
    vi.stubGlobal('uni', { connectSocket: connect });
  });
  afterEach(() => {
    cleanup.splice(0).forEach((run) => run());
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('明确请求独立 SocketTask，传回调避免 Promise 化包装，最后监听取消后释放', () => {
    const client = createWebSocket({ url: 'wss://example.test' });
    cleanup.push(() => client.close());
    expect(client.socket).toBeNull();
    const listener = vi.fn();
    const off = client.onMessage(listener);
    expect(client.socket).toBe(tasks[0]);
    expect(connect.mock.calls[0][0]).toMatchObject({
      multiple: true,
      complete: expect.any(Function),
    });
    tasks[0].open();
    tasks[0].messageHandler?.({ data: 'raw' });
    expect(listener).toHaveBeenCalledWith('raw');
    off();
    expect(tasks[0].close).toHaveBeenCalledOnce();
    expect(tasks[0].offMessage).toHaveBeenCalledOnce();
    expect(client.state).toBe('idle');
    expect(client.socket).toBeNull();
  });

  it('CONNECTING 时取消后，迟到打开的任务立即关闭，不恢复主题和心跳', () => {
    const client = createWebSocket({
      url: 'wss://example.test',
      heartbeat: { message: 'ping' },
    });
    cleanup.push(() => client.close());
    client.onMessage(vi.fn());
    client.close();
    expect(client.socket).toBeNull();
    expect(tasks[0].close).toHaveBeenCalledOnce();
    tasks[0].open();
    expect(tasks[0].close).toHaveBeenCalledTimes(2);
    expect(client.state).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
    expect(tasks[0].send).not.toHaveBeenCalled();
  });

  it('每次连接重新读取鉴权头和子协议', () => {
    let token = 'first';
    const client = createWebSocket({
      url: 'wss://example.test',
      header: () => ({ token }),
      protocols: () => [token],
    });
    cleanup.push(() => client.close());
    client.onMessage(vi.fn());
    tasks[0].open();
    token = 'second';
    client.reconnect();
    expect(client.socket).toBe(tasks[1]);
    expect(client.socket).not.toBe(tasks[0]);
    expect(connect.mock.calls[1][0]).toMatchObject({
      header: { token: 'second' },
      protocols: ['second'],
    });
  });

  it('异步发送失败被观察并重连，不自动重放失败报文', async () => {
    const client = createWebSocket({ url: 'wss://example.test', reconnect: { delay: 1 } });
    cleanup.push(() => client.close());
    const error = vi.fn();
    client.onError(error);
    client.onMessage(vi.fn());
    tasks[0].open();
    tasks[0].failSend = true;
    expect(client.send('command')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.socket).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(error.mock.calls[0][0].stage).toBe('transport');
    expect(tasks).toHaveLength(2);
    expect(client.socket).toBe(tasks[1]);
    tasks[1].open();
    expect(tasks[1].send).not.toHaveBeenCalled();
  });

  it('sendAsync 等待对应任务的发送回调，success 完成，fail 拒绝', async () => {
    const ws = createWebSocket({ url: 'wss://example.test', reconnect: false });
    cleanup.push(() => ws.close());
    const ready = ws.connectAsync();
    tasks[0].open();
    await ready;
    let request!: UniApp.SendSocketMessageOptions;
    tasks[0].send.mockImplementation((options: UniApp.SendSocketMessageOptions) => {
      request = options;
    });
    const completed = vi.fn();
    const bytes = new ArrayBuffer(2);
    const sent = ws.sendAsync(bytes).then(completed);
    expect(request.data).toBe(bytes);
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    request.success?.({ errMsg: 'ok' });
    await sent;
    expect(completed).toHaveBeenCalledOnce();
    const failed = expect(ws.sendAsync('END')).rejects.toMatchObject({ stage: 'transport' });
    request.fail?.({ errMsg: 'send failed' });
    await failed;
    expect(ws.state).toBe('closed');
  });

  it('同步的 connectSocket 调用失败仍能清理迟到返回的任务', () => {
    connect.mockImplementation((options: UniApp.ConnectSocketOption) => {
      options.fail?.({ errMsg: 'connect failed' });
      const task = new Task();
      tasks.push(task);
      return task;
    });
    const client = createWebSocket({ url: 'wss://example.test', reconnect: false });
    cleanup.push(() => client.close());
    client.onMessage(vi.fn());
    expect(client.state).toBe('closed');
    expect(tasks[0].close).toHaveBeenCalledOnce();
  });

  it('宿主没有 off 方法时仍可隔离旧任务的回调', () => {
    const client = createWebSocket({ url: 'wss://example.test' });
    cleanup.push(() => client.close());
    const listener = vi.fn();
    client.onMessage(listener);
    const task = tasks[0];
    Object.assign(task, {
      offOpen: undefined,
      offMessage: undefined,
      offError: undefined,
      offClose: undefined,
    });
    task.open();
    client.reconnect();
    tasks[1].open();
    task.messageHandler?.({ data: 'old' });
    expect(listener).not.toHaveBeenCalled();
    expect(client.state).toBe('open');
  });

  it('单个解绑方法抛错也继续清理监听并关闭底层连接', () => {
    const client = createWebSocket({ url: 'wss://example.test' });
    cleanup.push(() => client.close());
    client.connect();
    const task = tasks[0];
    task.open();
    task.offOpen.mockImplementation(() => {
      throw new Error('unsupported');
    });
    client.close();
    expect(task.offMessage).toHaveBeenCalledOnce();
    expect(task.offClose).toHaveBeenCalledOnce();
    expect(task.offError).toHaveBeenCalledOnce();
    expect(task.close).toHaveBeenCalledOnce();
    expect(client.state).toBe('closed');
  });

  it('鉴权头 getter 误用异步时明确报错并消化拒绝', async () => {
    const client = createWebSocket({
      url: 'wss://example.test',
      reconnect: false,
      header: (() => Promise.reject(new Error('bad header'))) as unknown as () => Record<
        string,
        string
      >,
    });
    cleanup.push(() => client.close());
    client.connect();
    await Promise.resolve();
    expect(connect).not.toHaveBeenCalled();
    expect(client.state).toBe('closed');
    expect(client.lastError?.stage).toBe('connect');
  });
});
