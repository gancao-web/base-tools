# createWebSocket

不依赖 React、Vue 的 WebSocket 客户端，支持按需连接、连接共享、有限重试、业务心跳和可选的主题协议。普通 JS、React、Vue 使用相同客户端；无需为了共享连接额外引入 Provider。

## 基础用法

```ts
import { createWebSocket } from '@base-web-kits/base-tools-web';

// 在应用公共模块创建一次，其他模块 import 同一个实例。
export const ws = createWebSocket({ url: 'wss://example.com/events' });

ws.onError((error) => console.error(error.stage, error.message));
ws.onStateChange(({ state }) => {
  if (state === 'open') ws.send('hello');
});

// 首个消息订阅自动连接，最后一个订阅移除后自动断开。
const unsubscribe = ws.onMessage((data) => console.log(data));
// 离开页面时调用 unsubscribe()。
```

每次 `createWebSocket()` 都创建独立实例，即使 URL 相同也不合并；需要共享时复用同一实例。创建本身不访问浏览器 API，也不连接。状态和错误观察者不维持连接，不自动连接，也不影响引用计数。

默认接收字符串或 `ArrayBuffer`，不解析 JSON。Web 发送支持字符串、`ArrayBuffer`、类型化数组、`DataView` 和 `Blob`。`send` 返回 `false` 表示当前未连接或未接受数据；`true` 只表示交给传输层，不代表服务端已收到。未连接时不排队，重连后不重放业务消息。

## 消息解码

默认按原样接收字符串或 `ArrayBuffer`，不自动解析 JSON。服务端推送 JSON 文本时，可以用 `decode` 转成业务对象，再通过 `onMessage` 接收：

```ts
type OrderEvent = { orderId: string; status: string };

const ws = createWebSocket<OrderEvent>({
  url: 'wss://example.com/orders',
  decode(data) {
    if (typeof data !== 'string') return undefined;
    return JSON.parse(data) as OrderEvent;
  },
});

const unsubscribe = ws.onMessage((event) => {
  console.log('订单状态更新：', event.orderId, event.status);
});
// 不再需要消息时调用 unsubscribe()。
```

`decode` 必须同步返回；返回 `undefined` 时丢弃消息，抛错时通知 `onError`，不自动重连。异步业务处理放在监听回调中。消息解码可独立使用，无需配置主题订阅。

## 等待连接和发送

需要先连接、再发送时，可以使用 Promise 接口，并用 `try/catch` 处理失败：

```ts
const ws = createWebSocket({ url: 'wss://example.com/events' });

try {
  await ws.connectAsync();
  await ws.sendAsync('hello');
} catch (error) {
  console.error('连接或发送失败：', error);
}
```

- `connectAsync()` 与 `connect()` 一样主动保持连接，但会等待连接打开；已打开时立即完成，并发调用共用同一连接。本次连接失败、超时或 URL 为空时拒绝；自动重连仍按配置执行，不会让已拒绝的 Promise 再次成功。
- `sendAsync(data)` 等待本次发送操作的结果，失败时拒绝。未连接时立即拒绝，不自动连接、不缓存、不重发；底层发送错误仍会通知 `onError`。
- Web 发送完成表示数据已交给浏览器发送队列；uni 表示宿主调用了本次发送的 `success` 回调。两者都不表示服务端已收到或处理完成。
- 暂停、关闭、主动重连或连接中断时，未完成的连接/发送等待会被拒绝，旧连接的迟到结果不会改写新连接状态。

不需要等待结果时，继续使用 `connect()` 和 `send()` 即可。

## 生命周期和鉴权

| 操作 | 行为 |
| --- | --- |
| 首次 `onMessage` / `subscribe` | 自动连接，后续监听共享连接 |
| 最后一个消息/主题监听取消 | 未主动保持连接时自动断开并取消全部定时器，未来首次订阅可重新连接 |
| `connect()` | 主动连接并保持，即使没有订阅也保持，直到 `pause()` 或 `close()` |
| `connectAsync()` | 与 `connect()` 相同，并返回等待本次连接打开的 Promise；失败或被取消时拒绝 |
| `reconnect()` | 取消旧连接和重试，重新读取 URL；保持按需模式，空闲时不额外建立连接 |
| `pause()` | 暂停连接和重试，保留全部监听；调用 `connect/reconnect` 后继续使用 |
| `close()` | 最终关闭，清理连接、定时器和全部监听；此实例不可恢复，重复调用无影响 |

临时停用实时更新时用 `pause()`，恢复后继续使用原有监听，新增监听不会自动解除暂停，须调用 `connect()` 或 `reconnect()`。退出登录、切换账号或确定不再使用时调用 `close()`；再次使用需创建新实例，不能对已关闭的实例重新连接、发送消息或注册监听。自动断线重连仍保留订阅；恢复连接不会补发断开期间错过的消息。

```ts
const ws = createWebSocket({
  url: () => {
    const token = readToken();
    return token ? buildSocketUrl(token) : undefined;
  },
});

const unsubscribe = ws.onMessage((data) => console.log(data));

// 临时停用实时更新，保留消息监听。
ws.pause();

// 恢复实时更新，或同一用户刷新 token 后，重新读取地址并连接；原有监听继续有效。
ws.reconnect();

// 退出登录或不再使用时，关闭连接并清理全部资源；此 ws 不能再使用。
ws.close();
```

重新登录时，重新调用 `createWebSocket()` 创建实例，并注册需要的监听。共享连接时，各页面应获取新实例，不能继续持有已关闭的旧实例。

URL 可以是字符串、同步或异步 getter，每次实际连接重新读取。返回空值时暂停本轮，不轮询、不继续重试；鉴权准备好后由应用显式通知 `connect/reconnect`。单独修改外部 token 不会自动更新已建立的连接。浏览器只支持 URL 和子协议鉴权，不能通过此封装添加任意握手请求头；`protocols` 也支持 getter。

身份变化必须由应用识别。同一用户刷新 token 可以保留主题重连；切换用户先 `close()` 旧实例，再创建新实例并注册监听。框架 Effect、Vue watch 或 store.subscribe 都可以用于通知，工具库不绑定任何 store、token 字段、JWT 格式或跳登录行为。token 过期但值没变化时，也要由服务端约定或应用 HTTP 鉴权处理确认。

## 重连与心跳

默认开启有限重连，最多重试 3 次，不包括首次连接。默认等待时间从 1000ms 起指数增加，带 ±20% 随机抖动，最终等待时间不超过 30000ms，减少服务端恢复时的集中重连。连接持续打开 5000ms 后才清零重试次数，避免刚连上便断开时无限刷新重试额度。主动暂停、关闭或无需保持连接时都不会触发重连。耗尽重试后新增监听不会隐式重置预算，应用可显式 `reconnect()`。

```ts
const ws = createWebSocket({
  url: 'wss://example.com/events',
  reconnect: {
    maxRetries: 3, // 最多重试 3 次
    // 省略 delay 使用默认退避策略。设置 delay: 3000 可改为每次等待 3 秒
    stableTime: 5000, // 连接稳定 5 秒后清零重试次数；0 保留打开即清零的行为
  },
  heartbeat: {
    // 与服务端约定：发送 CHECK，回复 ALIVE。
    message: 'CHECK',
    isHeartbeatResponse: (data) => data === 'ALIVE',
  },
});
```

`reconnect: false` 禁用自动重连；`maxRetries: Infinity` 显式无限重试。策略和退避函数同步执行，失败时停止重试并报告错误。工具库不硬编码任何关闭码为鉴权失效。状态通知的 `close` 保留宿主提供的关闭信息，浏览器握手失败通常无法获得 HTTP 状态。

默认前三次重试分别等待 800～1200ms、1600～2400ms 和 3200～4800ms。显式设置 `delay` 时，直接使用指定的毫秒数或函数返回值，不额外添加抖动。函数接收从 1 开始的重试序号。

重连成功时，`open` 状态通知可能携带尚未清零的重试次数。如需沿用旧版的固定 3 秒间隔和打开即清零的行为，设置 `reconnect: { delay: 3000, stableTime: 0 }`。

`shouldAutoReconnect` 用于区分可以重试的连接故障和需要业务处理的断开原因，例如网络波动允许重试，被踢下线则停止自动重试。它只在仍需连接、未暂停且重试次数未耗尽时调用，必须同步返回布尔值：`true` 允许本次重试，`false` 停止本轮自动重试；不配置时按默认重连策略重试。同一会话的外部条件恢复后，可调用 `connect()` 或 `reconnect()`；已调用 `close()` 的实例需重新创建。

`connectionTimeout` 包含异步 URL 获取及握手，默认 10000ms，设为 0 禁用。取消、超时或重连后，旧 URL 结果及旧传输的迟到事件不会复活连接或投递消息。

所有计时配置使用毫秒，最大值为 `2147483647`，超出宿主计时器范围会明确报错。URL getter 可以异步；解码、主题协议、心跳、重连策略及平台 header/protocols getter 必须同步返回，误传 Promise 会报告错误。

心跳默认关闭，报文必须显式提供，可以是动态生成函数。仅设置报文时按间隔发送，不推断应答格式；配置 `isHeartbeatResponse` 才启用应答超时，默认 10000ms。显式配置 `timeout` 必须同时提供 `isHeartbeatResponse`。该机制是应用消息，不是浏览器未开放的协议级 Ping/Pong 控制帧。

`isHeartbeatResponse` 用于检测连接看似正常、服务端却不再响应的情况，需要服务端支持对应的心跳应答。它在 `decode` 之前接收每条原始消息，必须同步返回布尔值：`true` 表示心跳应答，消息被内部消费，并结束当前应答等待，不进入 `decode`、`onMessage` 或主题监听；`false` 表示其他消息，继续业务处理，不结束等待，也不会立即触发重连。例如发送 `CHECK` 后等待 `ALIVE`，即使期间收到订单更新，也只有 `ALIVE` 能结束等待。超过 `timeout` 仍未收到匹配应答时，按重连策略处理。

## 主题订阅

主题订阅是可选能力，需要服务端支持按主题订阅和取消订阅。

主题（topic）表示你关心的一类消息，例如 `order:1001` 表示订单 1001 的状态更新。适合使用主题订阅的场景是：订单列表和详情抽屉同时显示同一个订单，需要共享实时数据；关闭详情抽屉后，列表仍需继续更新。

原生 WebSocket 没有主题协议，服务端需要支持双方约定的订阅/取消订阅报文。假设服务端收到 `{ "op": "join", "channel": "order:1001" }` 后开始推送该订单，收到对应的 `leave` 后停止推送，业务消息格式如下：

```json
{ "channel": "order:1001", "status": "配送中" }
```

`topics` 是协议适配配置：告诉客户端如何识别消息所属的主题，以及如何生成订阅/取消订阅报文。下面的 `channel`、`op`、`join` 和 `leave` 都是示例服务端约定，不是工具库内置字段或指令：

```ts
type OrderEvent = { channel: string; status: string };

// 在公共模块创建一次，列表和详情抽屉复用同一个 ws。
const ws = createWebSocket<OrderEvent>({
  url: 'wss://example.com/orders',
  decode(data) {
    if (typeof data !== 'string') return undefined;
    return JSON.parse(data) as OrderEvent;
  },
  topics: {
    // 收到消息后，按主题分发给对应的本地监听。
    getTopic: (event) => event.channel,
    // 返回要发送给服务端的报文；由客户端在需要时调用。
    subscribe: (channel) => JSON.stringify({ op: 'join', channel }),
    unsubscribe: (channel) => JSON.stringify({ op: 'leave', channel }),
  },
});

// 以下按用户操作顺序展示：步骤 1～4 由各组件处理，步骤 5 由应用统一处理。

// 1. 列表开始显示订单 1001：首次订阅自动连接，连接成功后发送 join。
const unsubscribeList = ws.subscribe('order:1001', (event) => {
  console.log('更新列表中订单 1001 的状态：', event.status);
});

// 2. 打开订单 1001 的详情抽屉：增加本地监听，不重复发送 join。
const unsubscribeDetail = ws.subscribe('order:1001', (event) => {
  console.log('更新详情抽屉中的订单状态：', event.status);
});

// 3. 关闭详情抽屉：只移除详情监听，列表继续接收消息，不发送 leave。
unsubscribeDetail();

// 4. 列表也不再需要该订单：移除最后一个监听，连接正常时发送 leave。
unsubscribeList();

// 5. 退出登录或不再使用时，关闭连接并清理全部资源；此 ws 不能再使用。
ws.close();
```

`unsubscribeList` 和 `unsubscribeDetail` 是自行命名的变量，保存 `ws.subscribe()` 返回的取消监听函数，不是内置 API。每个取消函数只移除它对应的那一次监听；列表和详情抽屉应分别在不再需要数据或卸载时调用各自的取消函数。

这里有两层订阅：`ws.subscribe(topic, listener)` 注册本地监听；`topics.subscribe(topic)` 生成发给服务端的订阅报文。客户端按同一主题的本地监听数量管理服务端订阅，也就是引用计数：

| 用户操作         | `order:1001` 的本地监听数 | 服务端交互（连接正常时）     |
| ---------------- | ------------------------- | ---------------------------- |
| 列表开始监听     | 1                         | 发送一次 `join`              |
| 打开详情抽屉     | 2                         | 不重复发送 `join`            |
| 收到订单状态更新 | 2                         | 列表和详情的回调各执行一次   |
| 关闭详情抽屉     | 1                         | 不发送 `leave`，列表继续更新 |
| 列表取消监听     | 0                         | 发送 `leave`                 |

最后一个主题监听移除后，如果没有其他消息/主题监听，且没有通过 `connect()` 显式保持连接，客户端会自动断开。取消某个主题不影响其他主题。

这种设计适合多个组件独立使用同一主题：每个组件只管理自己的监听，不必协调其他组件是否还需要数据。若服务端只推送当前用户的全部通知，不支持按主题订阅，直接使用 `onMessage()` 即可，无需配置 `topics`。当前接口不提供服务端订阅确认或额外订阅参数的专门机制；需要这些能力时，应按实际服务端协议另行设计。

- 订阅/取消订阅函数必须同步返回可直接发送的字符串或二进制，不隐式执行 JSON 编码。
- 同主题的多个监听只发送一次订阅，最后一个监听移除后发送取消；重连成功只恢复当前主题。
- `onMessage` 接收所有解码后的业务消息，可以和主题监听共存。没有主题的消息仍会交付全局监听。
- 不设置主题数量上限；服务端的订阅额度或应用资源限制由应用按具体协议处理。
- 同一个回调重复注册也按独立订阅计数，取消函数幂等。关闭旧实例后，旧取消函数不会影响新实例的同名主题。

## API

| 配置                | 说明                                                                    |
| ------------------- | ----------------------------------------------------------------------- |
| `url`               | 必填，地址或 getter；空值等待外部通知                                   |
| `protocols`         | Web 子协议或 getter                                                     |
| `decode`            | 同步解码，可过滤；默认原始消息                                          |
| `reconnect`         | 布尔值或 `{ maxRetries, delay, stableTime, shouldAutoReconnect }`       |
| `connectionTimeout` | 默认 10000ms，0 禁用                                                    |
| `heartbeat`         | 可选，必须配置 `message`，其余为 `interval/isHeartbeatResponse/timeout` |
| `topics`            | 可选，提供 `getTopic/subscribe/unsubscribe`                             |

实例提供 `socket`、`state`、`lastError` 只读属性，及上述连接、发送、订阅方法。`onStateChange(listener)`、`onError(listener)` 均返回取消函数。

`socket` 返回当前原生 `WebSocket` 对象，可按需读取 `bufferedAmount`、`protocol`、`readyState` 等属性。尚未创建底层对象，以及暂停、断开或关闭后返回 `null`；重连后会更换对象，请每次通过 `ws.socket` 获取，避免缓存旧引用。读取此属性不会创建连接，也不新增定时器或发送统计。

```ts
// 读取浏览器尚未发送到网络的数据量，单位字节；当前没有底层对象时取 0。
const bufferedAmount = ws.socket?.bufferedAmount ?? 0;
```

`socket` 属性只读，但返回的原生对象仍可操作。发送和连接控制建议使用封装方法；直接调用原生 `send()` 会绕过发送检查和错误处理，直接调用原生 `close()` 可能触发自动重连。修改原生 `binaryType` 或事件处理方式时，也需自行保证与封装的消息类型和生命周期约定一致。

状态为 `idle / connecting / open / reconnecting / closed`。暂停、重试停止和主动关闭都可能显示 `closed`，只有主动调用 `close()` 会永久结束实例。`WebSocketStateChange` 包含状态、当前重试次数及可用的关闭信息、错误；`WebSocketClientError` 保留 `stage` 和 `cause`。阶段为 `connect / transport / timeout / heartbeat / decode / protocol / send / listener`。工具库不自动输出 URL、鉴权或消息正文，也不新增日志、Toast 或跳登录。

业务监听可返回 Promise；单个监听的同步异常和异步拒绝通过错误监听报告，不中断其他监听。解码、协议回调出错不会自动重连。状态、错误观察者自身的异常被隔离，不递归报错。旧连接上已经启动的异步业务操作无法由工具库取消，但其迟到拒绝不会再写入新连接的错误状态。
