import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebSocket, WebSocketClientError } from '../../src/web/network/webSocket';

class Socket extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 0;
  binaryType = 'blob';
  bufferedAmount = 0;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  });
  constructor(
    readonly url: string,
    readonly protocols?: string | string[],
  ) {
    super();
    Socket.instances.push(this);
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  message(data: unknown) {
    this.dispatchEvent(Object.assign(new Event('message'), { data }));
  }
}

describe('Web createWebSocket', () => {
  const cleanup: Array<() => void> = [];
  beforeEach(() => {
    vi.useFakeTimers();
    Socket.instances = [];
    vi.stubGlobal('WebSocket', Socket);
  });
  afterEach(() => {
    cleanup.splice(0).forEach((run) => run());
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('按需创建原生实例，使用 arraybuffer 接收，不依赖 UI 框架', () => {
    const client = createWebSocket({ url: 'wss://example.test' });
    cleanup.push(() => client.close());
    expect(Socket.instances).toHaveLength(0);
    expect(client.socket).toBeNull();
    const listener = vi.fn();
    const off = client.onMessage(listener);
    const socket = Socket.instances[0];
    expect(client.socket).toBe(socket);
    expect(socket.binaryType).toBe('arraybuffer');
    socket.bufferedAmount = 1024;
    expect(client.socket?.bufferedAmount).toBe(1024);
    socket.open();
    socket.message('raw');
    expect(listener).toHaveBeenCalledWith('raw');
    off();
    expect(socket.close).toHaveBeenCalledOnce();
    expect(client.state).toBe('idle');
    expect(client.socket).toBeNull();
    socket.message('late');
    socket.open();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(client.state).toBe('idle');
  });

  it('重连重新读取地址和子协议，旧浏览器事件已移除', async () => {
    let token = 'first';
    const client = createWebSocket({
      url: () => `wss://example.test/${token}`,
      protocols: () => [token],
    });
    cleanup.push(() => client.close());
    client.onMessage(vi.fn());
    expect(client.socket).toBeNull();
    await Promise.resolve();
    const old = Socket.instances[0];
    expect(client.socket).toBe(old);
    old.open();
    token = 'second';
    client.reconnect();
    expect(client.socket).toBeNull();
    await Promise.resolve();
    expect(client.socket).toBe(Socket.instances[1]);
    expect(Socket.instances[1].protocols).toEqual(['second']);
    expect(Socket.instances[1].url).toContain('second');
    old.dispatchEvent(new Event('error'));
    expect(client.state).toBe('connecting');
  });

  it('socket 在打开回调中可读取，暂停和失败时清空，恢复后返回新对象', async () => {
    const ws = createWebSocket({ url: 'wss://example.test', reconnect: { delay: 10 } });
    cleanup.push(() => ws.close());
    const opened: Array<WebSocket | null> = [];
    ws.onStateChange(({ state }) => {
      if (state === 'open') opened.push(ws.socket);
    });
    ws.onMessage(vi.fn());
    const first = Socket.instances[0];
    first.open();
    expect(opened).toEqual([first]);
    ws.pause();
    expect(ws.socket).toBeNull();
    ws.reconnect();
    const second = Socket.instances[1];
    expect(ws.socket).toBe(second);
    second.open();
    expect(opened).toEqual([first, second]);
    second.dispatchEvent(new Event('error'));
    expect(ws.socket).toBeNull();
    await vi.advanceTimersByTimeAsync(10);
    expect(ws.socket).toBe(Socket.instances[2]);
    ws.close();
    expect(ws.socket).toBeNull();
  });

  it('支持原生字符串、ArrayBuffer、View 和 Blob，但不隐式编码对象', () => {
    const client = createWebSocket({ url: 'wss://example.test' });
    cleanup.push(() => client.close());
    client.connect();
    const socket = Socket.instances[0];
    socket.open();
    const values = ['text', new ArrayBuffer(2), new Uint8Array([1]), new Blob(['data'])];
    for (const value of values) expect(client.send(value)).toBe(true);
    expect(socket.send.mock.calls.map(([data]) => data)).toEqual(values);
    expect(client.send({ hello: true } as unknown as string)).toBe(false);
    expect(client.lastError).toBeInstanceOf(WebSocketClientError);
  });

  it('异步接口等待原生连接打开，发送成功表示已交给浏览器', async () => {
    const ws = createWebSocket({ url: 'wss://example.test' });
    cleanup.push(() => ws.close());
    const ready = ws.connectAsync();
    const socket = Socket.instances[0];
    socket.open();
    await ready;
    const bytes = new ArrayBuffer(2);
    await expect(ws.sendAsync(bytes)).resolves.toBeUndefined();
    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(socket.send).toHaveBeenCalledWith(bytes);
  });

  it('不支持 WebSocket 的环境可创建客户端，连接时明确报告错误', () => {
    vi.stubGlobal('WebSocket', undefined);
    const client = createWebSocket({ url: 'wss://example.test', reconnect: false });
    cleanup.push(() => client.close());
    const error = vi.fn();
    client.onError(error);
    client.connect();
    expect(client.state).toBe('closed');
    expect(error.mock.calls[0][0].stage).toBe('connect');
  });

  it('子协议 getter 误用异步时明确报错并消化拒绝', async () => {
    const client = createWebSocket({
      url: 'wss://example.test',
      reconnect: false,
      protocols: (() => Promise.reject(new Error('bad protocol'))) as unknown as () => string[],
    });
    cleanup.push(() => client.close());
    client.connect();
    await Promise.resolve();
    expect(Socket.instances).toHaveLength(0);
    expect(client.state).toBe('closed');
    expect(client.lastError?.stage).toBe('connect');
  });
});
