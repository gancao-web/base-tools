# Base Tools Uni Catalog

- 包名: `@base-web-kits/base-tools-uni`
- 安装: `pnpm add @base-web-kits/base-tools-uni`
- 入口: `src/uni/index.ts`

## Modules

### ..

#### shared

##### network

###### action
- 来源: `src/shared/network/action.ts`
- 导出: `ApiActionConfig`、`ApiTaskConfig`

###### response
- 来源: `src/shared/network/response.ts`
- 导出: `ApiResponseConfig`、`ApiResponseConfigOptions`、`getResponseResult`、`getResponseValue`、`RequestResponseOptions`、`RequestResponseTransformer`、`ResponseInfo`、`ResponseKey`、`ResponseTransformer`、`TransformResponseContext`

###### webSocketTypes
- 来源: `src/shared/network/webSocketTypes.ts`
- 导出: `WebSocketClient`、`WebSocketClientError`、`WebSocketClientOptions`、`WebSocketClientState`、`WebSocketCloseInfo`、`WebSocketData`、`WebSocketErrorStage`、`WebSocketHeartbeatOptions`、`WebSocketMessageListener`、`WebSocketReconnectContext`、`WebSocketReconnectOptions`、`WebSocketStateChange`、`WebSocketTopicProtocol`

### async
- 来源: `src/uni/async/index.ts`
- 导出: `enhanceUniApi`、`UniApiConfig`

### bean

#### HistoryStorage
- 来源: `src/uni/bean/HistoryStorage.ts`
- 导出: `HistoryStorage`

### config
- 来源: `src/uni/config/index.ts`
- 导出: `AppConfig`、`AppLogInfo`、`getBaseToolsConfig`、`setBaseToolsConfig`

### file
- 来源: `src/uni/file/index.ts`
- 导出: `getFileUrl`、`getIconBg`、`getIconUrl`、`openDocument`

### hooks

#### useOn
- 来源: `src/uni/hooks/useOn.ts`
- 导出: `useOn`

### media
- 来源: `src/uni/media/index.ts`
- 导出: `chooseImage`、`chooseMedia`、`ChooseMediaFile`、`chooseVideo`、`saveImageToPhotosAlbum`

### network

#### load
- 来源: `src/uni/network/load.ts`
- 导出: `downloadFile`、`loadFontFace`、`UploadConfig`、`UploadData`、`UploadError`、`uploadFile`

#### request
- 来源: `src/uni/network/request.ts`
- 导出: `request`、`RequestConfig`、`RequestConfigBase`、`RequestData`、`RequestTask`、`SseRequestTask`、`TransformRequestContext`、`TransformRequestResult`

#### webSocket
- 来源: `src/uni/network/webSocket.ts`
- 导出: `createWebSocket`、`WebSocketClient`、`WebSocketClientOptions`

### other
- 来源: `src/uni/other/index.ts`
- 导出: `authorize`、`getAuthCode`、`getSetting`、`navigateToMiniProgram`、`openOfficialAccountArticle`、`openOfficialAccountProfile`、`requestSubscribeMessage`

### pay
- 来源: `src/uni/pay/index.ts`
- 导出: `toPayWx`

### router
- 来源: `src/uni/router/index.ts`
- 导出: `back`、`checkLogin`、`href`、`toHome`、`toLogin`

### string
- 来源: `src/uni/string/index.ts`
- 导出: `withUnitRpx`

### system
- 来源: `src/uni/system/index.ts`
- 导出: `copyText`、`getAppBaseInfo`、`getDeviceInfo`、`getPlatformOs`、`getPlatformUni`、`getSafeAreaBottom`、`getSafeAreaTop`、`getStatusBarHeight`、`getWindowHeight`、`getWindowInfo`、`getWindowWidth`、`scanCode`

### ui
- 来源: `src/uni/ui/index.ts`
- 导出: `showLoading`、`showModal`、`tabScrollToCenter`、`toast`

### update
- 来源: `src/uni/update/index.ts`
- 导出: `mpUpdate`

### url
- 来源: `src/uni/url/index.ts`
- 导出: `getUrlNumber`、`getUrlParam`、`getUrlParams`
