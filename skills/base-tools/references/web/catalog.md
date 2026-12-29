# Base Tools Web Catalog

- 包名: `@base-web-kits/base-tools-web`
- 安装: `pnpm add @base-web-kits/base-tools-web`
- 入口: `src/web/index.ts`

## Modules

### ..

#### shared

##### network

###### action
- 来源: `src/shared/network/action.ts`
- 导出: `ApiActionConfig`、`ApiTaskConfig`

###### fetch
- 来源: `src/shared/network/fetch.ts`
- 导出: `createFetchRequest`、`FetchRequestHeader`、`filterRequestData`、`filterRequestHeader`、`getCacheHeaders`、`handleFetchStreamResponse`、`parseFetchResponse`、`SseTask`

###### response
- 来源: `src/shared/network/response.ts`
- 导出: `ApiResponseConfig`、`ApiResponseConfigOptions`、`getResponseResult`、`getResponseValue`、`RequestResponseOptions`、`RequestResponseTransformer`、`ResponseKey`、`ResponseTransformer`、`TransformResponseContext`

###### webSocketTypes
- 来源: `src/shared/network/webSocketTypes.ts`
- 导出: `WebSocketClient`、`WebSocketClientError`、`WebSocketClientOptions`、`WebSocketClientState`、`WebSocketCloseInfo`、`WebSocketData`、`WebSocketErrorStage`、`WebSocketHeartbeatOptions`、`WebSocketMessageListener`、`WebSocketReconnectContext`、`WebSocketReconnectOptions`、`WebSocketStateChange`、`WebSocketTopicProtocol`

### clipboard
- 来源: `src/web/clipboard/index.ts`
- 导出: `copyBlob`、`copyHtml`、`copyImage`、`copyNode`、`copyRtf`、`copyTable`、`copyText`、`copyUrl`

### config
- 来源: `src/web/config/index.ts`
- 导出: `AppConfig`、`AppLogInfo`、`getBaseToolsConfig`、`setBaseToolsConfig`

### cookie
- 来源: `src/web/cookie/index.ts`
- 导出: `getCookie`、`removeCookie`、`setCookie`

### device
- 来源: `src/web/device/index.ts`
- 导出: `getBrowserName`、`getBrowserVersion`、`getDevicePixelRatio`、`getOS`、`getUA`、`isAndroid`、`isAndroidTablet`、`isAppleOS`、`isChrome`、`isIOS`、`isIPad`、`isMobile`、`isPC`、`isTablet`、`isTouchSupported`、`isWeChat`

### dom
- 来源: `src/web/dom/index.ts`
- 导出: `getWindowHeight`、`getWindowScrollLeft`、`getWindowScrollTop`、`getWindowWidth`、`isInViewport`、`lockBodyScroll`、`unlockBodyScroll`、`windowScrollTo`

### network

#### download
- 来源: `src/web/network/download.ts`
- 导出: `download`、`getDispositionFileName`、`hasCss`、`hasJs`、`loadCss`、`loadJs`、`preloadImage`

#### loadFontFace
- 来源: `src/web/network/loadFontFace.ts`
- 导出: `loadFontFace`、`LoadFontFaceOptions`

#### request
- 来源: `src/web/network/request.ts`
- 导出: `request`、`RequestConfig`、`RequestConfigBase`、`RequestData`、`RequestMethod`、`RequestTask`、`ResponseData`、`SseRequestTask`、`TransformRequestContext`、`TransformRequestResult`

#### uploadFile
- 来源: `src/web/network/uploadFile.ts`
- 导出: `OnUploadProgressUpdate`、`UploadConfig`、`UploadData`、`UploadError`、`UploadFail`、`uploadFile`、`UploadFileConfig`、`UploadFileOption`、`UploadProgressEvent`、`UploadTask`

#### webSocket
- 来源: `src/web/network/webSocket.ts`
- 导出: `createWebSocket`、`WebSocketClient`、`WebSocketClientOptions`、`WebSocketSendData`

### storage
- 来源: `src/web/storage/index.ts`
- 导出: `getLocalStorage`、`removeLocalStorage`、`setLocalStorage`

### url
- 来源: `src/web/url/index.ts`
- 导出: `getUrlNumber`、`getUrlParam`、`getUrlParams`
