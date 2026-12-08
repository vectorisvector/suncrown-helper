# Fleet Tools · 极轻量多号舰队引擎 & 监控面板

一套专为《烈日王城》多号挂机打造的单机极轻量 Chromium 共享池引擎与监控控制面板。在 Apple M4 (16 GB RAM) 单机实测稳定运行 **40+ 账号**（Load ~2、Swap ~1.6 GB、GPU CPU <10%、冷启动 ~30 秒、单账号 JS 堆 ~22 MB）。

## 模块说明

| 文件 | 作用 |
| --- | --- |
| `fleet-pool.js` | **核心共享进程池引擎**：单 Chromium 进程 + 独立 `BrowserContext` 隔离 cookie/IndexedDB/代理；极简 ~740B glTF 2.0 `.glb` 占位模型替代 33 MB 3D 资产；禁用 WebAudio PCM 解码；44ms 原生节拍器替代 40 个独立 Blob Worker；登录后开启零合成层 CSS 模式；支持 `evalOnTargetMux` 单条持久 Browser CDP WebSocket 多路复用与按需渲染截图（`__SC_RENDER_ONE_FRAME__`）。 |
| `fleet-ctl.js` | **舰队命令行控制器**：批量启动/重启/热更/状态巡检/按账号切模式（升级 / 打金 / 市场挂单参数批量下发）。 |
| `monitor-server.js` | **实时监控与自愈后端**：单条复用 CDP WebSocket 限流轮询全员实时状态；内置单标签页异常自愈看门狗（25s 瞬时抖动宽限）；30 分钟滑动净产出（含钱包钻 + 挂单钻 + 已售估值）与持久化历史；HTTP API + Dashboard 服务（默认监听 `:18888`）。 |
| `dashboard.html` | **《烈日王城 · 沙海诸侯录》可视化看板**：74 把官方武器品阶配色、双视图（军牌画廊 / 诸侯名录）、净资产/USDT 速率统计、右侧千里窥镜实时画面抽屉与远程操作。 |
| `proxy-bridge-34.js` | **本地无认证代理桥接器**：将上游需认证 HTTP 代理池映射为本地免认证端口，供多 `BrowserContext` 无弹窗直连分流。 |

## 运行前本地配置（不入库，已加入 `.gitignore`）

1. 在运行目录准备 `accounts.json`（账号列表，含索引、邮箱/密码或独立代理端口）
2. 如使用代理分流，准备 `upstream-proxies.txt` 并启动 `node fleet-tools/proxy-bridge-34.js`
3. 启动共享池：`node fleet-tools/fleet-pool.js`
4. 启动监控面板：`node fleet-tools/monitor-server.js`（打开 `http://127.0.0.1:18888/`）
