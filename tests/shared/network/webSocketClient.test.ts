import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  createSocketClient,
  type WebSocketTransportHandlers,
} from '../../../src/shared/network/webSocketClient';
import type {
  WebSocketClientOptions,
  WebSocketData,
} from '../../../src/shared/network/webSocketTypes';

type Socket = { url: string; handlers: WebSocketTransportHandlers; send: Mock; close: Mock };
let sockets: Socket[];
let cleanup: Array<() => void>;
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function create<Message = WebSocketData>(options: Partial<WebSocketClientOptions<Message>> = {}) {
  const client = createSocketClient(
    { url: 'wss://example.test/push', ...options },
    (url, handlers) => {
      const socket = { url, handlers, send: vi.fn(), close: vi.fn() };
      sockets.push(socket);
      return socket;
    },
    (data) => typeof data === 'string' || data instanceof ArrayBuffer,
  );
  cleanup.push(() => client.close());
  return client;
}
type Push = { channel: string; value: number };
const protocol = {
  getTopic: (message: Push) => message.channel,
  subscribe: (topic: string) => `SUB ${topic}`,
  unsubscribe: (topic: string) => `UNSUB ${topic}`,
};

describe('WebSocket 共享核心', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    cleanup = [];
  });
  afterEach(() => {
    cleanup.forEach((run) => run());
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('每次创建独立实例，观察状态/错误不会连接，首个消息监听才连接', () => {
    const one = create();
    const two = create();
    expect(one).not.toBe(two);
    one.onError(vi.fn());
    one.onStateChange(vi.fn());
    expect(sockets).toHaveLength(0);
    one.onMessage(vi.fn());
    two.onMessage(vi.fn());
    expect(sockets).toHaveLength(2);
  });

  it('多个监听共享传输，最后一个监听释放才关闭，重复释放不影响新监听', () => {
    const client = create();
    const offOne = client.onMessage(vi.fn());
    const offTwo = client.onMessage(vi.fn());
    sockets[0].handlers.open();
    offOne();
    expect(sockets[0].close).not.toHaveBeenCalled();
    offTwo();
    expect(sockets[0].close).toHaveBeenCalledOnce();
    expect(client.state).toBe('idle');
    const offThree = client.onMessage(vi.fn());
    offOne();
    offTwo();
    expect(sockets).toHaveLength(2);
    expect(sockets[1].close).not.toHaveBeenCalled();
    offThree();
  });

  it('同一个回调的两次注册也是两个独立订阅', () => {
    const client = create();
    const listener = vi.fn();
    const first = client.onMessage(listener);
    const second = client.onMessage(listener);
    sockets[0].handlers.open();
    sockets[0].handlers.message('one');
    expect(listener).toHaveBeenCalledTimes(2);
    first();
    sockets[0].handlers.message('two');
    expect(listener).toHaveBeenCalledTimes(3);
    second();
    expect(client.state).toBe('idle');
  });

  it('默认透传字符串与二进制，不默认 JSON，不缓存未发送消息', () => {
    const client = create();
    const listener = vi.fn();
    client.onMessage(listener);
    expect(client.send('before-open')).toBe(false);
    sockets[0].handlers.open();
    const bytes = new ArrayBuffer(4);
    sockets[0].handlers.message('{"hello":1}');
    sockets[0].handlers.message(bytes);
    expect(listener.mock.calls).toEqual([['{"hello":1}'], [bytes]]);
    expect(sockets[0].send).not.toHaveBeenCalled();
    expect(client.send(bytes)).toBe(true);
    expect(sockets[0].send).toHaveBeenCalledWith(bytes);
  });

  describe('异步连接和发送', () => {
    it('connectAsync 等待打开，并发调用共享连接，已打开时立即完成且保持连接', async () => {
      const ws = create();
      const opened = vi.fn();
      const waiting = Promise.all([ws.connectAsync(), ws.connectAsync()]).then(opened);
      await flush();
      expect(opened).not.toHaveBeenCalled();
      expect(sockets).toHaveLength(1);
      sockets[0].handlers.open();
      await waiting;
      expect(opened).toHaveBeenCalledOnce();
      await ws.connectAsync();
      expect(sockets).toHaveLength(1);
      const off = ws.onMessage(vi.fn());
      off();
      expect(ws.state).toBe('open');
    });

    it.each(['transport', 'timeout', 'empty'] as const)(
      'connectAsync 在 %s 时拒绝，不遗留等待',
      async (mode) => {
        const ws = create({
          url: mode === 'empty' ? () => undefined : 'wss://example.test',
          connectionTimeout: 10,
          reconnect: false,
        });
        const rejected = expect(ws.connectAsync()).rejects.toMatchObject({
          stage: mode === 'empty' ? 'connect' : mode,
        });
        if (mode === 'transport') sockets[0].handlers.error('offline');
        if (mode === 'timeout') await vi.advanceTimersByTimeAsync(10);
        await rejected;
        expect(ws.state).toBe('closed');
        expect(vi.getTimerCount()).toBe(0);
      },
    );

    it.each(['pause', 'close', 'reconnect'] as const)(
      '%s 取消当前 connectAsync，旧连接打开不能完成新等待',
      async (action) => {
        const ws = create();
        const rejected = expect(ws.connectAsync()).rejects.toMatchObject({ stage: 'connect' });
        const old = sockets[0];
        ws[action]();
        await rejected;
        old.handlers.open();
        if (action === 'reconnect') {
          expect(ws.state).toBe('connecting');
          const ready = ws.connectAsync();
          sockets[1].handlers.open();
          await ready;
          expect(ws.state).toBe('open');
        } else {
          expect(ws.state).toBe('closed');
          expect(vi.getTimerCount()).toBe(0);
        }
      },
    );

    it('connectAsync 首次失败即拒绝，后续自动重试仍按原策略执行', async () => {
      const ws = create({ reconnect: { maxRetries: 1, delay: 1 } });
      const rejected = expect(ws.connectAsync()).rejects.toMatchObject({ stage: 'transport' });
      sockets[0].handlers.error('offline');
      await rejected;
      expect(ws.state).toBe('reconnecting');
      await vi.advanceTimersByTimeAsync(1);
      sockets[1].handlers.open();
      expect(ws.state).toBe('open');
    });

    it.each(['not-open', 'invalid', 'throw'] as const)(
      'sendAsync 在 %s 时拒绝，不自动连接或缓存消息',
      async (mode) => {
        const ws = create({ reconnect: false });
        if (mode !== 'not-open') {
          ws.connect();
          sockets[0].handlers.open();
        }
        if (mode === 'throw')
          sockets[0].send.mockImplementation(() => {
            throw new Error('send failed');
          });
        const data = mode === 'invalid' ? ({} as unknown as string) : 'message';
        await expect(ws.sendAsync(data)).rejects.toMatchObject({
          stage: mode === 'throw' ? 'transport' : 'send',
        });
        if (mode === 'not-open') expect(sockets).toHaveLength(0);
      },
    );

    it('sendAsync 分别等待每次发送结果，失败时保留原始原因并通知错误监听', async () => {
      const ws = create({ reconnect: false });
      const errors = vi.fn();
      ws.onError(errors);
      ws.connect();
      sockets[0].handlers.open();
      let finishFirst!: () => void;
      let failSecond!: (cause: unknown) => void;
      sockets[0].send
        .mockReturnValueOnce(new Promise<void>((resolve) => {
          finishFirst = resolve;
        }))
        .mockReturnValueOnce(new Promise<void>((_, reject) => {
          failSecond = reject;
        }));
      const completed = vi.fn();
      const first = ws.sendAsync('first').then(completed);
      const second = expect(ws.sendAsync('second')).rejects.toMatchObject({
        stage: 'transport',
        cause: 'offline',
      });
      await flush();
      expect(completed).not.toHaveBeenCalled();
      finishFirst();
      await first;
      expect(completed).toHaveBeenCalledOnce();
      expect(ws.state).toBe('open');
      failSecond('offline');
      await second;
      expect(errors).toHaveBeenCalledOnce();
      expect(ws.state).toBe('closed');
    });

    it.each(['pause', 'close', 'reconnect'] as const)(
      '%s 取消未完成的 sendAsync，迟到发送失败不影响新连接',
      async (action) => {
        const ws = create();
        const errors = vi.fn();
        ws.onError(errors);
        ws.connect();
        sockets[0].handlers.open();
        let failSend!: (cause: unknown) => void;
        sockets[0].send.mockReturnValue(new Promise<void>((_, reject) => {
          failSend = reject;
        }));
        const rejected = expect(ws.sendAsync('message')).rejects.toMatchObject({ stage: 'send' });
        ws[action]();
        await rejected;
        if (action === 'reconnect') sockets[1].handlers.open();
        failSend('late failure');
        await flush();
        expect(errors).not.toHaveBeenCalled();
        expect(ws.lastError).toBeUndefined();
        expect(ws.state).toBe(action === 'reconnect' ? 'open' : 'closed');
        expect(vi.getTimerCount()).toBe(0);
      },
    );
  });

  it('未订阅的发送型客户端可手动连接并保持，pause 后不因新增监听自动恢复', () => {
    const client = create();
    client.connect();
    sockets[0].handlers.open();
    const off = client.onMessage(vi.fn());
    off();
    expect(client.state).toBe('open');
    client.pause();
    client.onMessage(vi.fn());
    expect(sockets).toHaveLength(1);
    client.reconnect();
    expect(sockets).toHaveLength(2);
  });

  it.each(['connect', 'reconnect'] as const)(
    'pause 保留消息和主题监听、停止心跳，%s 后恢复订阅',
    async (resume) => {
      const ws = create<Push>({
        decode: (data) => JSON.parse(data as string),
        topics: protocol,
        heartbeat: {
          message: 'CHECK',
          interval: 100,
          timeout: 50,
          isHeartbeatResponse: (data) => data === 'ALIVE',
        },
      });
      const messages = vi.fn();
      const topic = vi.fn();
      const addedWhilePaused = vi.fn();
      ws.onMessage(messages);
      ws.subscribe('same', topic);
      sockets[0].handlers.open();
      await vi.advanceTimersByTimeAsync(100);
      expect(sockets[0].send).toHaveBeenLastCalledWith('CHECK');
      ws.pause();
      expect(ws.state).toBe('closed');
      expect(vi.getTimerCount()).toBe(0);
      expect(ws.send('paused')).toBe(false);
      ws.onMessage(addedWhilePaused);
      const message = { channel: 'same', value: 1 };
      sockets[0].handlers.message(JSON.stringify(message));
      expect(messages).not.toHaveBeenCalled();
      expect(topic).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60000);
      expect(sockets).toHaveLength(1);
      ws[resume]();
      expect(sockets).toHaveLength(2);
      sockets[1].handlers.open();
      expect(sockets[1].send.mock.calls).toEqual([['SUB same']]);
      sockets[1].handlers.message(JSON.stringify(message));
      expect(messages.mock.calls).toEqual([[message]]);
      expect(topic.mock.calls).toEqual([[message]]);
      expect(addedWhilePaused.mock.calls).toEqual([[message]]);
    },
  );

  it('重连重新读取 token，旧连接的所有迟到事件都被隔离', async () => {
    let token = 'first';
    const client = create({ url: () => `wss://example.test?token=${token}` });
    const listener = vi.fn();
    client.onMessage(listener);
    await flush();
    const old = sockets[0];
    old.handlers.open();
    token = 'second';
    client.reconnect();
    await flush();
    expect(sockets[1].url).toContain('second');
    sockets[1].handlers.open();
    old.handlers.open();
    old.handlers.message('old');
    old.handlers.close({ code: 1006 });
    old.handlers.error('old');
    sockets[1].handlers.message('new');
    expect(listener.mock.calls).toEqual([['new']]);
    expect(client.state).toBe('open');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('过期的异步 URL 结果不会建立连接', async () => {
    let release!: (url: string) => void;
    const client = create({
      url: () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    });
    client.onMessage(vi.fn());
    client.close();
    release('wss://late.test');
    await flush();
    expect(sockets).toHaveLength(0);
    expect(client.state).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('空 URL 暂停且不轮询，外部通知重连后才读取新 URL', async () => {
    let url: string | undefined;
    const getter = vi.fn(() => url);
    const client = create({ url: getter });
    client.onMessage(vi.fn());
    await flush();
    await vi.advanceTimersByTimeAsync(60000);
    expect(getter).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(0);
    url = 'wss://ready.test';
    client.reconnect();
    await flush();
    expect(sockets[0].url).toBe(url);
  });

  it.each([
    { random: 0, delays: [800, 1600, 3200] },
    { random: 0.5, delays: [1000, 2000, 4000] },
    { random: 0.9999, delays: [1200, 2400, 4800] },
  ])('默认最多重试 3 次，指数退避并带抖动（随机值 $random）', async ({ random, delays }) => {
    vi.spyOn(Math, 'random').mockReturnValue(random);
    const client = create();
    client.onMessage(vi.fn());
    for (let attempt = 0; attempt < 4; attempt++) {
      const socket = sockets[attempt];
      socket.handlers.error(new Error('offline'));
      socket.handlers.close({ code: 1006 });
      if (attempt < 3) {
        const delay = delays[attempt];
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(sockets).toHaveLength(attempt + 1);
        await vi.advanceTimersByTimeAsync(1);
        expect(sockets).toHaveLength(attempt + 2);
      }
    }
    expect(client.state).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('增加重试次数后，默认退避加上抖动也不超过 30 秒', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.75);
    const client = create({ reconnect: { maxRetries: 6 } });
    client.connect();
    for (const delay of [1100, 2200, 4400, 8800, 17600, 30000]) {
      const count = sockets.length;
      sockets[count - 1].handlers.close({ code: 1006 });
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sockets).toHaveLength(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(count + 1);
    }
  });

  it.each([undefined, 50])('达到稳定期才清零重试次数（stableTime=%s）', async (stableTime) => {
    const threshold = stableTime ?? 5000;
    const client = create({ reconnect: { maxRetries: 1, delay: 1, stableTime } });
    client.connect();
    sockets[0].handlers.open();
    sockets[0].handlers.close({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1);
    sockets[1].handlers.open();
    await vi.advanceTimersByTimeAsync(threshold - 1);
    sockets[1].handlers.close({ code: 1006 });
    expect(client.state).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);

    client.reconnect();
    sockets[2].handlers.open();
    sockets[2].handlers.close({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1);
    sockets[3].handlers.open();
    await vi.advanceTimersByTimeAsync(threshold);
    sockets[3].handlers.close({ code: 1006 });
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(5);
  });

  it('stableTime 为 0 时保留打开即重置预算的行为', async () => {
    const client = create({ reconnect: { maxRetries: 1, delay: 1, stableTime: 0 } });
    client.connect();
    for (let index = 0; index < 3; index++) {
      sockets[index].handlers.open();
      sockets[index].handlers.close({ code: 1006 });
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(sockets).toHaveLength(4);
  });

  it.each([
    ['message', 'disabled'],
    ['topic', 'disabled'],
    ['message', 'denied'],
    ['topic', 'denied'],
  ] as const)('错误回调新增 %s 监听不会绕过 %s 重连限制', (kind, mode) => {
    const policy = vi.fn(() => false);
    const ws = create<Push>({
      topics: protocol,
      reconnect: mode === 'disabled' ? false : { shouldAutoReconnect: policy },
    });
    ws.onMessage(vi.fn());
    ws.onError(() => {
      if (kind === 'message') ws.onMessage(vi.fn());
      else ws.subscribe('same', vi.fn());
    });
    sockets[0].handlers.open();
    sockets[0].handlers.error('offline');
    expect(sockets).toHaveLength(1);
    expect(ws.state).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
    if (mode === 'denied') expect(policy).toHaveBeenCalledOnce();
  });

  it.each(['message', 'topic'] as const)(
    '错误回调新增 %s 监听遵守等待时间和重试次数，显式重连后仍可使用',
    async (kind) => {
      const ws = create<Push>({
        topics: protocol,
        decode: (data) => JSON.parse(data as string),
        reconnect: { maxRetries: 1, delay: 3000 },
      });
      const listener = vi.fn();
      ws.onMessage(vi.fn());
      ws.onError(() => {
        if (kind === 'message') ws.onMessage(listener);
        else ws.subscribe('same', listener);
      });
      sockets[0].handlers.open();
      sockets[0].handlers.error('offline');
      expect(ws.state).toBe('reconnecting');
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2999);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(2);
      // 重试连接尚未成功便再次失败，此时已用完唯一一次重试。
      sockets[1].handlers.error('still offline');
      expect(ws.state).toBe('closed');
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60000);
      expect(sockets).toHaveLength(2);
      ws.reconnect();
      expect(sockets).toHaveLength(3);
      sockets[2].handlers.open();
      const message = { channel: 'same', value: 1 };
      sockets[2].handlers.message(JSON.stringify(message));
      expect(listener.mock.calls).toEqual([[message], [message]]);
    },
  );

  it.each(['message', 'topic'] as const)(
    '重连状态回调新增 %s 监听时仍等待指定时间，重连后正常接收消息',
    async (kind) => {
      const ws = create<Push>({
        decode: (data) => JSON.parse(data as string),
        topics: protocol,
        reconnect: { delay: 3000 },
      });
      const listener = vi.fn();
      let registered = false;
      ws.onMessage(vi.fn());
      ws.onStateChange(({ state }) => {
        if (state !== 'reconnecting' || registered) return;
        registered = true;
        if (kind === 'message') ws.onMessage(listener);
        else ws.subscribe('order:1001', listener);
      });
      sockets[0].handlers.open();
      sockets[0].handlers.close({ code: 1006 });
      expect(registered).toBe(true);
      expect(ws.state).toBe('reconnecting');
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2999);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(2);
      sockets[1].handlers.open();
      const message = { channel: 'order:1001', value: 1 };
      sockets[1].handlers.message(JSON.stringify(message));
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith(message);
      expect(ws.state).toBe('open');
    },
  );

  it('重连状态回调主动关闭时清理已安排的重试', async () => {
    const ws = create();
    ws.onMessage(vi.fn());
    ws.onStateChange(({ state }) => {
      if (state === 'reconnecting') ws.close();
    });
    sockets[0].handlers.open();
    sockets[0].handlers.close({ code: 1006 });
    expect(ws.state).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60000);
    expect(sockets).toHaveLength(1);
  });

  it('重试等待期间主动关闭后不再连接', async () => {
    const client = create();
    client.onMessage(vi.fn());
    sockets[0].handlers.close({ code: 1000 });
    client.close();
    await vi.advanceTimersByTimeAsync(60000);
    expect(sockets).toHaveLength(1);
    expect(client.state).toBe('closed');
  });

  it('应用可按关闭原因决定重试，工具库不硬编码 1008', async () => {
    const first = create();
    first.onMessage(vi.fn());
    sockets[0].handlers.close({ code: 1008 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(sockets).toHaveLength(2);
    first.close();
    const policy = vi.fn((context) => context.close?.code !== 1008);
    const second = create({ reconnect: { shouldAutoReconnect: policy } });
    second.onMessage(vi.fn());
    sockets[2].handlers.close({ code: 1008, reason: 'application policy' });
    expect(second.state).toBe('closed');
    expect(policy).toHaveBeenCalledWith(
      expect.objectContaining({ retry: 1, close: { code: 1008, reason: 'application policy' } }),
    );
  });

  it('握手/URL 获取受超时约束，0 可禁用，退避可按重试序号配置', async () => {
    const client = create({
      connectionTimeout: 100,
      reconnect: { maxRetries: 1, delay: (retry) => retry * 10 },
    });
    client.onMessage(vi.fn());
    await vi.advanceTimersByTimeAsync(100);
    expect(client.lastError?.stage).toBe('timeout');
    await vi.advanceTimersByTimeAsync(10);
    expect(sockets).toHaveLength(2);
    client.close();
    const noTimeout = create({ connectionTimeout: 0 });
    noTimeout.onMessage(vi.fn());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('同步及异步 URL 错误均可观察，有限重试策略失败时停止', async () => {
    const client = create({
      url: () => {
        throw new Error('auth failed');
      },
      reconnect: false,
    });
    const errors = vi.fn();
    client.onError(errors);
    client.onMessage(vi.fn());
    expect(client.state).toBe('closed');
    expect(errors.mock.calls[0][0]).toMatchObject({
      stage: 'connect',
      cause: { message: 'auth failed' },
    });
    const second = create({
      url: () => Promise.reject(new Error('async auth')),
      reconnect: { delay: () => -1 },
    });
    second.onMessage(vi.fn());
    await flush();
    expect(second.state).toBe('closed');
    expect(second.lastError?.message).toContain('policy');
  });

  it('解码可过滤消息，解析失败不关闭连接，异步解码明确拒绝且不产生未处理拒绝', async () => {
    const client = create<number>({
      decode: (data) => (data === 'skip' ? undefined : JSON.parse(data as string)),
    });
    const messages = vi.fn();
    const errors = vi.fn();
    client.onError(errors);
    client.onMessage(messages);
    sockets[0].handlers.open();
    sockets[0].handlers.message('skip');
    sockets[0].handlers.message('invalid');
    sockets[0].handlers.message('0');
    expect(messages.mock.calls).toEqual([[0]]);
    expect(errors.mock.calls[0][0].stage).toBe('decode');
    const asyncClient = create<Promise<unknown>>({ decode: () => Promise.reject('bad decoder') });
    asyncClient.onMessage(vi.fn());
    sockets[1].handlers.open();
    sockets[1].handlers.message('data');
    await flush();
    expect(asyncClient.lastError?.cause).toBeInstanceOf(TypeError);
  });

  it('同步、异步消费者异常相互隔离，状态与错误观察者异常也不破坏连接', async () => {
    const client = create();
    const errors = vi.fn();
    const good = vi.fn();
    client.onError(() => {
      throw new Error('logger');
    });
    client.onError(errors);
    client.onStateChange(() => Promise.reject('observer'));
    client.onMessage(() => {
      throw new Error('sync');
    });
    client.onMessage(() => Promise.reject(new Error('async')));
    client.onMessage(good);
    sockets[0].handlers.open();
    sockets[0].handlers.message('data');
    await flush();
    expect(good).toHaveBeenCalledWith('data');
    expect(errors).toHaveBeenCalledTimes(2);
    expect(client.state).toBe('open');
  });

  it('主题去重、引用计数、原始协议发送与全局监听可共存', () => {
    const client = create<Push>({ topics: protocol, decode: (data) => JSON.parse(data as string) });
    const first = vi.fn();
    const second = vi.fn();
    const global = vi.fn();
    const offGlobal = client.onMessage(global);
    const offFirst = client.subscribe('alpha', first);
    const offSecond = client.subscribe('alpha', second);
    sockets[0].handlers.open();
    expect(sockets[0].send.mock.calls).toEqual([['SUB alpha']]);
    sockets[0].handlers.message('{"channel":"alpha","value":1}');
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(global).toHaveBeenCalledOnce();
    offFirst();
    expect(sockets[0].send).toHaveBeenCalledTimes(1);
    offSecond();
    expect(sockets[0].send).toHaveBeenLastCalledWith('UNSUB alpha');
    expect(client.state).toBe('open');
    offGlobal();
    expect(client.state).toBe('idle');
  });

  it('重连只恢复当前主题，打开回调期间新注册的主题也只发送一次', async () => {
    const client = create<Push>({ topics: protocol });
    client.subscribe('keep', vi.fn());
    const remove = client.subscribe('remove', vi.fn());
    client.onStateChange(({ state }) => {
      if (state === 'open') client.subscribe('late', vi.fn());
    });
    sockets[0].handlers.open();
    expect(sockets[0].send.mock.calls).toEqual([['SUB late'], ['SUB keep'], ['SUB remove']]);
    remove();
    sockets[0].handlers.close({ code: 1006 });
    await vi.advanceTimersByTimeAsync(3000);
    sockets[1].handlers.open();
    expect(sockets[1].send).toHaveBeenCalledTimes(2);
    expect(sockets[1].send.mock.calls).toEqual(
      expect.arrayContaining([['SUB keep'], ['SUB late']]),
    );
  });

  it('close 结束旧实例，新实例的消息和主题监听不受旧取消函数影响', () => {
    const ws = create<Push>({
      topics: protocol,
      decode: (data) => JSON.parse(data as string),
    });
    const oldMessage = vi.fn();
    const oldTopic = vi.fn();
    const errors = vi.fn();
    const states = vi.fn();
    ws.onError(errors);
    ws.onStateChange(states);
    const offOldMessage = ws.onMessage(oldMessage);
    const offOldTopic = ws.subscribe('same', oldTopic);
    sockets[0].handlers.open();
    ws.close();
    expect(ws.state).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
    expect(() => ws.reconnect()).toThrow('closed');
    expect(sockets).toHaveLength(1);
    expect(states).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'closed' }));
    const nextWs = create<Push>({
      topics: protocol,
      decode: (data) => JSON.parse(data as string),
    });
    const messageListener = vi.fn();
    const topicListener = vi.fn();
    const nextErrors = vi.fn();
    nextWs.onError(nextErrors);
    nextWs.onMessage(messageListener);
    nextWs.subscribe('same', topicListener);
    sockets[1].handlers.open();
    offOldMessage();
    offOldTopic();
    const message = { channel: 'same', value: 1 };
    sockets[1].handlers.message(JSON.stringify(message));
    expect(oldMessage).not.toHaveBeenCalled();
    expect(oldTopic).not.toHaveBeenCalled();
    expect(messageListener.mock.calls).toEqual([[message]]);
    expect(topicListener.mock.calls).toEqual([[message]]);
    expect(sockets[1].send.mock.calls).toEqual([['SUB same']]);
    sockets[1].handlers.message('invalid JSON');
    expect(nextErrors).toHaveBeenCalledWith(expect.objectContaining({ stage: 'decode' }));
    expect(errors).not.toHaveBeenCalled();
    expect(states).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'closed' }));
  });

  it('主题协议必须显式配置，编码或取主题失败可观察且不重连', () => {
    const raw = create();
    expect(() => raw.subscribe('one', vi.fn())).toThrow('protocol');
    const broken = create<Push>({
      topics: {
        ...protocol,
        subscribe: () => {
          throw new Error('encode');
        },
        getTopic: () => {
          throw new Error('lookup');
        },
      },
    });
    const global = vi.fn();
    broken.onMessage(global);
    broken.subscribe('one', vi.fn());
    sockets[0].handlers.open();
    expect(broken.lastError?.stage).toBe('protocol');
    sockets[0].handlers.message('raw');
    expect(global).toHaveBeenCalledWith('raw');
    expect(broken.state).toBe('open');
  });

  it('心跳默认关闭；只提供报文时只定时发送，不假设响应格式', async () => {
    const raw = create();
    raw.onMessage(vi.fn());
    sockets[0].handlers.open();
    await vi.advanceTimersByTimeAsync(60000);
    expect(sockets[0].send).not.toHaveBeenCalled();
    const client = create({ heartbeat: { message: 'CHECK', interval: 100 } });
    const off = client.onMessage(vi.fn());
    sockets[1].handlers.open();
    await vi.advanceTimersByTimeAsync(200);
    expect(sockets[1].send.mock.calls).toEqual([['CHECK'], ['CHECK']]);
    off();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('心跳应答被消费并恢复计时，无关消息不能冒充应答，超时进入重连', async () => {
    const client = create({
      heartbeat: {
        message: 'CHECK',
        interval: 100,
        timeout: 50,
        isHeartbeatResponse: (data) => data === 'OK',
      },
    });
    const listener = vi.fn();
    client.onMessage(listener);
    sockets[0].handlers.open();
    await vi.advanceTimersByTimeAsync(100);
    sockets[0].handlers.message('OK');
    expect(listener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    sockets[0].handlers.message('business');
    await vi.advanceTimersByTimeAsync(50);
    expect(listener).toHaveBeenCalledWith('business');
    expect(client.state).toBe('reconnecting');
    expect(client.lastError?.stage).toBe('heartbeat');
  });

  it('错误的发送数据不被隐式序列化或重放，传输发送异常会重连', () => {
    const client = create();
    client.onMessage(vi.fn());
    sockets[0].handlers.open();
    expect(client.send({ action: 'bad' } as unknown as string)).toBe(false);
    expect(client.lastError?.stage).toBe('send');
    expect(client.state).toBe('open');
    sockets[0].send.mockImplementation(() => {
      throw new Error('send failed');
    });
    expect(client.send('data')).toBe(false);
    expect(client.state).toBe('reconnecting');
  });

  it('状态回调可在连接准备时销毁，错误回调可主动关闭，均不残留计时器', () => {
    const client = create();
    client.onStateChange(() => client.close());
    client.onMessage(vi.fn());
    expect(client.state).toBe('closed');
    expect(sockets).toHaveLength(0);
    const second = create();
    second.onError(() => second.close());
    second.onMessage(vi.fn());
    sockets[0].handlers.error('bad');
    expect(second.state).toBe('closed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('close 最终清理、重复调用安全，异步消费者的迟到失败不进入新会话', async () => {
    const client = create();
    let reject!: (error: Error) => void;
    const off = client.onMessage(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
    );
    const errors = vi.fn();
    client.onError(errors);
    sockets[0].handlers.open();
    sockets[0].handlers.message('data');
    client.close();
    client.close();
    client.pause();
    off();
    reject(new Error('late'));
    await flush();
    expect(errors).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(client.state).toBe('closed');
    expect(() => client.connect()).toThrow('closed');
    expect(() => client.reconnect()).toThrow('closed');
    expect(() => client.onMessage(vi.fn())).toThrow('closed');
    expect(() => client.subscribe('same', vi.fn())).toThrow('closed');
    expect(() => client.onStateChange(vi.fn())).toThrow('closed');
    expect(() => client.onError(vi.fn())).toThrow('closed');
    expect(() => client.send('data')).toThrow('closed');
    await expect(client.connectAsync()).rejects.toThrow('closed');
    await expect(client.sendAsync('data')).rejects.toThrow('closed');
  });

  it('关闭传输失败时，错误观察者也不能复活正在销毁的客户端', () => {
    const client = create();
    client.onMessage(vi.fn());
    sockets[0].close.mockImplementation(() => {
      throw new Error('close failed');
    });
    client.onError(() => client.connect());
    client.close();
    expect(client.state).toBe('closed');
    expect(sockets).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('已耗尽的重试不会被新增监听隐式重置，显式 reconnect 可恢复', () => {
    const client = create({ reconnect: false });
    client.onMessage(vi.fn());
    sockets[0].handlers.error('offline');
    client.onMessage(vi.fn());
    expect(sockets).toHaveLength(1);
    client.reconnect();
    expect(sockets).toHaveLength(2);
  });

  it('消息处理期间切换会话，不再交付该旧消息给其他监听', () => {
    const client = create();
    const next = vi.fn();
    client.onMessage(() => client.close());
    client.onMessage(next);
    sockets[0].handlers.open();
    sockets[0].handlers.message('old session');
    expect(next).not.toHaveBeenCalled();
    expect(client.state).toBe('closed');
  });

  it('同步打开的传输也在实例赋值后恢复主题，不丢失首次订阅', () => {
    const send = vi.fn();
    const client = createSocketClient<Push, string>(
      { url: 'wss://example.test', topics: protocol },
      (_, handlers) => {
        handlers.open();
        return { send, close() {} };
      },
      (data) => typeof data === 'string',
    );
    cleanup.push(() => client.close());
    client.subscribe('sync', vi.fn());
    expect(send).toHaveBeenCalledWith('SUB sync');
    expect(client.state).toBe('open');
  });

  it('超时的 URL 准备不阻塞下一代连接，迟到结果不创建传输', async () => {
    let release!: (url: string) => void;
    let count = 0;
    const client = create({
      url: () =>
        ++count === 1
          ? new Promise<string>((resolve) => {
              release = resolve;
            })
          : 'wss://new.test',
      connectionTimeout: 10,
      reconnect: { delay: 1 },
    });
    client.onMessage(vi.fn());
    await vi.advanceTimersByTimeAsync(11);
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe('wss://new.test');
    sockets[0].handlers.open();
    release('wss://old.test');
    await flush();
    expect(sockets).toHaveLength(1);
    expect(client.state).toBe('open');
  });

  it('发送时同步收到心跳应答也不会残留应答超时', async () => {
    const client = create({
      heartbeat: {
        message: 'CHECK',
        interval: 100,
        timeout: 10,
        isHeartbeatResponse: (data) => data === 'OK',
      },
    });
    client.onMessage(vi.fn());
    sockets[0].handlers.open();
    sockets[0].send.mockImplementation(() => sockets[0].handlers.message('OK'));
    await vi.advanceTimersByTimeAsync(250);
    expect(sockets[0].send).toHaveBeenCalledTimes(2);
    expect(client.state).toBe('open');
  });

  it('没有项目主题数量常量，可按配置发送二进制主题协议', () => {
    const frame = new ArrayBuffer(2);
    const client = create<Push>({
      topics: { ...protocol, subscribe: () => frame, unsubscribe: () => frame },
    });
    for (let index = 0; index < 25; index++) client.subscribe(String(index), vi.fn());
    sockets[0].handlers.open();
    expect(sockets[0].send).toHaveBeenCalledTimes(25);
    expect(sockets[0].send).toHaveBeenCalledWith(frame);
  });

  it.each(['pause', 'close', 'reconnect', 'release'] as const)(
    '关闭失败的观察者销毁客户端后，%s 的旧流程不得覆盖终态',
    (action) => {
      const client = create();
      const off = client.onMessage(vi.fn());
      sockets[0].handlers.open();
      sockets[0].close.mockImplementation(() => {
        throw new Error('close failed');
      });
      client.onError(() => client.close());
      if (action === 'release') off();
      else client[action]();
      expect(client.state).toBe('closed');
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('失败清理中恢复的新连接不能被旧失败流程改成重连等待', () => {
    const client = create();
    client.onMessage(vi.fn());
    sockets[0].handlers.open();
    sockets[0].close.mockImplementation(() => {
      throw new Error('close failed');
    });
    client.onError((error) => {
      if (error.message !== 'Failed to close WebSocket') return;
      client.reconnect();
      sockets[1].handlers.open();
    });
    sockets[0].handlers.close({ code: 1006 });
    expect(client.state).toBe('open');
    expect(client.send('new connection')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('状态观察者重建同名状态后，不再把旧代状态交给后续观察者', () => {
    const client = create();
    let changed = false;
    client.onStateChange(({ state }) => {
      if (state !== 'connecting' || changed) return;
      changed = true;
      client.pause();
      client.reconnect();
    });
    const observer = vi.fn();
    client.onStateChange(observer);
    client.onMessage(vi.fn());
    expect(observer.mock.calls.filter(([change]) => change.state === 'connecting')).toHaveLength(1);
  });

  it.each(['decode', 'topic', 'listener'] as const)(
    '%s 回调切换连接后同步抛错，不污染新代的错误状态',
    (phase) => {
      let client!: ReturnType<typeof create>;
      const change = () => {
        client.reconnect();
        throw new Error('old callback');
      };
      client = create({
        decode: phase === 'decode' ? change : undefined,
        topics:
          phase === 'topic'
            ? { getTopic: change, subscribe: (topic) => topic, unsubscribe: (topic) => topic }
            : undefined,
      });
      const errors = vi.fn();
      client.onError(errors);
      client.onMessage(phase === 'listener' ? change : vi.fn());
      sockets[0].handlers.open();
      sockets[0].handlers.message('old');
      expect(errors).not.toHaveBeenCalled();
      expect(client.lastError).toBeUndefined();
    },
  );

  it('同步发送已被接受后，即使接收回调关闭连接也不能返回未接受', () => {
    const client = create();
    client.onMessage(() => client.close());
    sockets[0].handlers.open();
    sockets[0].send.mockImplementation(() => sockets[0].handlers.message('reply'));
    expect(client.send('command')).toBe(true);
    expect(client.state).toBe('closed');
  });

  it('异步心跳判定不能被当作 true 并吞掉全部业务消息', async () => {
    const client = create({
      heartbeat: {
        message: 'CHECK',
        isHeartbeatResponse: (() => Promise.resolve(false)) as unknown as (
          data: WebSocketData,
        ) => boolean,
      },
    });
    const listener = vi.fn();
    client.onMessage(listener);
    sockets[0].handlers.open();
    sockets[0].handlers.message('business');
    await flush();
    expect(listener).toHaveBeenCalledWith('business');
    expect(client.lastError?.stage).toBe('heartbeat');
  });

  it('异步重连策略明确失败，而不是被当作允许重试', async () => {
    const client = create({
      reconnect: {
        shouldAutoReconnect: (() => Promise.resolve(false)) as unknown as () => boolean,
      },
    });
    client.onMessage(vi.fn());
    sockets[0].handlers.error('offline');
    await flush();
    expect(client.state).toBe('closed');
    expect(client.lastError?.message).toContain('policy');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { connectionTimeout: -1 },
    { reconnect: { maxRetries: 1.5 } },
    { reconnect: { delay: -1 } },
    { reconnect: { stableTime: -1 } },
    { heartbeat: { message: 'x', interval: 0 } },
    { heartbeat: { message: 'x', timeout: 1 } },
    { connectionTimeout: 2 ** 31 },
    { reconnect: { delay: 2 ** 31 } },
    { heartbeat: { message: 'x', interval: 2 ** 31 } },
    { heartbeat: { message: 'x', isHeartbeatResponse: () => true, timeout: 2 ** 31 } },
  ])('错误配置在创建时立即拒绝：%o', (options) => {
    expect(() => create(options as Partial<WebSocketClientOptions>)).toThrow(TypeError);
  });
});
