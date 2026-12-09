# 更新记录

版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。0.x 期间次版本号带新功能、修订号带修复。

## 0.3.2 — 带上会话参数，修好按令牌认证的宿主下的懒加载

修 #1：在按标签页令牌认证的宿主（dsh-hub）下，`import()` 懒加载 `viewer.mjs` 与 `pdf.worker.mjs` 只带 cookie，PDF 渲染失败。

- **资产 URL 携带页面的会话参数。** `moduleAssetUrl()` 与 `assetUrl()` 现在把页面 URL 上的查询参数（`plugin-*` 除外）带到每一个资产 URL 上。这类宿主把令牌放在自己的页面 URL 里，注入脚本只能给 `fetch` / `XHR` / `<script src>` 补请求头；`import()` 与 `new Worker()` 根本不接受额外请求头，于是懒加载模块要么拿到登录页的 HTML（浏览器报 MIME 错），要么被路由到另一个账号的后端（404）。URL 是这条路径上唯一还剩的通道。续传与缓存不受影响：`plugin-rev` 仍是本插件自己的去重标记，资产本来就走 sha256 ETag 重校验。
- **渲染器把参数补回到每个兄弟模块上。** 相对模块说明符解析时会丢掉引用方的查询串（`a.mjs?token=T` 里 `import "./b.mjs"` 请求到的是不带参数的 `b.mjs`，已用 node 实测），所以 `viewer.mjs` 改成按 `import.meta.url` 的 search 重建每个兄弟模块与 `pdf.worker.mjs` 的 URL 再动态 import，尾部两个 re-export 也改成导出已导入的绑定。`bubble-text.mjs` 同理（`selection-text.mjs` 那条）。`pdf.worker.mjs` 必须与页面同源，否则 pdf.js 会把它换成不含任何凭据的 Blob URL。
- **有会话参数时改由主线程取 cMap/字体/wasm。** 这三类文件在 `useWorkerFetch: true` 下是 Worker 自己 `fetch` 的，而 Worker 的全局作用域不在宿主注入脚本覆盖范围内——同样只带 cookie。现在检测到页面带会话参数就传 `useWorkerFetch: false`，把请求挪回主线程交给宿主的 `fetch` 包装。代价是 Worker 侧的 ICC wasm 路径不再启用，CMYK 走降级（只影响色彩精度，不影响渲染）。工厂目录 URL 保持不带查询串，因为 pdf.js 用 `${baseUrl}${filename}` 直接拼接。
- 桌面壳与单用户直连没有会话参数，资产 URL 与改动前逐字节一致。
- 新增 `tests/session-params.mjs`（`npm run check:session`）：钉住参数透传、无参数时 URL 不变、`plugin-*` 不被误传、`viewer.mjs` 不再残留静态相对 import、兄弟模块清单完整、worker 同源、工厂目录可拼接。

## 0.3.1 — 补上访问检查

修一个安全问题：插件的 HTTP 路由此前没有走 DSH 的连接检查。

- **路由加访问检查。** `/fast-pdf/*` 下六条路由（资产、翻译、hello、file、sync、work）原本谁都能请求，包括浏览器里任意一个已打开的网页。现在每条都先问一次 `ctx.connection.requestRejection(req)`：Host/Origin 不可信回 403，没有有效会话回 401，只有通过了才进各自的处理逻辑。`inject` 相应加上 `connection`。检查包在注册处统一执行，以后新加的路由自动被覆盖。
- 这个缺陷由 awesome-dsh-plugin 的维护者在审 `0.3.0` 时指出，`0.3.0` 的收录条目里已带了一句说明；这版修好后会去掉那句。

## 0.3.0 — 首个公开发布

这是第一次发到 npm。0.1.x / 0.2.0 只在本地迭代，没有发布。

- 打包修正：`files` 补上 `extract.js` 与 `paths.js`。此前这两支从 `tools.js` 里被 import，却不在发布清单里，装上去会在加载阶段报 `ERR_MODULE_NOT_FOUND`。
- `private` 去掉，补 `repository` / `homepage` / `bugs` / `author` / `engines`。
- 补 `locale/en.json`、`locale/zh.json`，插件管理器里的标题与说明不再退回包名和英文描述。
- 补原创图标 `icon.svg` 与详情页配图 `docs/preview.svg`。
- 新增 `tests/pack-manifest.mjs`：检查发布清单、locale、图标、详情文档，并从 `index.js` / `client.js` 走一遍 import 图，确认每个会被加载的本地文件都在 `files` 里。挂在 `prepack` 上，清单漏文件时 `npm pack` 直接失败。

### 修复

- Windows 上从路径打开的文档，标题显示成整条路径（`C:\work\a.pdf`）而不是文件名。`fileNameOf` 原来只按 `/` 切，现在两种分隔符都认。

## 0.2.0

- 对话不必先打开面板也能读工作区的 PDF：宿主半边注册了 `pdf_open`、`pdf_search`、`pdf_read_pages`、`pdf_outline`、`pdf_page_image`、`pdf_list` 六个工具。
- 答案里的页码可以直接跳到那一页。

## 0.1.0

- 右侧栏 PDF 预览器接管 `.pdf`：连续滚动、缩放、适应宽度、目录、查找、页码跳转、文档属性、后退/前进、按标签页记阅读位置。
- 划词翻译、加密 PDF 密码卡片、标签页字节保留。
