# createWebSocket

基于 uni 独立 `SocketTask` 的 WebSocket 客户端，支持按需连接、连接共享、有限重试、业务心跳和可选的主题协议。不依赖 Vue、React 或 ahooks，不使用全局 `uni.onSocketMessage` 等 socket API。

## 基础用法

```ts
import { createWebSocket } from '@base-web-kits/base-tools-uni';

// 在应用公共模块创建一次，其他页面或组件 import 同一个实例。
export const ws = createWebSocket({ url: 'wss://example.com/events' });

ws.onError((error) => console.error(error.stage, error.message));

// 首个消息订阅自动连接，后续监听共享连接。
const unsubscribe = ws.onMessage((data) => console.log(data));
// 页面卸载时 unsubscribe()；没有其他监听且未主动保持连接时自动关闭。
```

多个页面共享连接时，复用同一个 `ws`。

## 共用能力

Web、uni 共用同一个核心，以下能力统一在 Web 文档维护；uni 使用时保留上面的导入方式，并注意下方的平台差异：

- [消息解码](../../web/network/webSocket.md#消息解码)：`decode` 转换消息，`onMessage` 接收业务数据。
- [等待连接和发送](../../web/network/webSocket.md#等待连接和发送)：使用 `connectAsync/sendAsync` 配合 `await` 和 `try/catch`。
- [生命周期和鉴权](../../web/network/webSocket.md#生命周期和鉴权)：连接控制、登录态更新、退出及切换账号。
- [重连与心跳](../../web/network/webSocket.md#重连与心跳)：重试策略、`shouldAutoReconnect`、`isHeartbeatResponse` 和时间单位。
- [主题订阅](../../web/network/webSocket.md#主题订阅)（可选）：`topics`、多个组件共享订阅及取消监听。
- [API 和错误处理](../../web/network/webSocket.md#api)：通用配置、实例方法、连接状态及错误回调。

## 平台差异

- `socket` 返回当前原生 `UniApp.SocketTask | null`，具体属性和方法以宿主平台为准；对象的生命周期和使用边界与 Web 版相同。
- 使用独立 `SocketTask`，创建时显式传 `complete` 回调，避免 uni 的 Promise 包装返回 Promise 而不是任务；为支付宝设置 `multiple: true`。
- 发送、接收支持字符串和 `ArrayBuffer`，不接受 Web 专有的 Blob/类型化数组发送类型，不隐式转换或编码 JSON。
- `header` 为可选的握手请求头，可传对象或同步 getter，每次连接重新读取。H5 不能设置自定义握手头，可按服务端约定使用 URL 或子协议鉴权；其他平台按宿主支持情况生效。
- `protocols` 为可选的子协议列表，可传字符串数组或同步 getter，仅在服务端要求时配置。
- `send()` 返回 `true` 仅表示已调用任务发送；宿主异步发送失败通过 `onError` 报告并按策略重连，不自动重放业务消息。
- `sendAsync()` 等待本次任务发送的 `success/fail` 回调，可通过 `try/catch` 捕获本次发送错误；成功不表示服务端已收到。
- 关闭信息取自任务回调的 `code/reason`，不提供 `wasClean`；握手失败时不保证能获得 HTTP 状态码。
- 连接、域名白名单、并发 socket 数量等限制沿用实际宿主。旧版不支持 `SocketTask` 的平台会明确报告连接失败，不回退到会覆盖其他连接的全局 API。
- 任务存在对应 `off` 方法时取消事件监听；没有时仍隔离旧代事件。某些宿主无法在连接准备阶段真正关闭，迟到的打开事件会立即再次关闭该任务，不恢复主题和心跳。

## 页面和组件生命周期

页面在 `onUnload` 中调用自己的取消监听函数，Vue 组件在卸载时取消。页面隐藏不等于卸载；若隐藏后不需要接收消息，应在 `onHide` 取消，在 `onShow` 重新订阅。

页面或组件卸载时只取消自己的监听，不要直接 `pause()` 或 `close()` 共享客户端，以免影响其他使用者；仅在应用明确不再复用该实例时调用 `close()`。
