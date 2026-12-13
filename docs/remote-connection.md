# 远程连接架构：排队在服务器，连接交给 CrossDesk

这份文档固定一个容易摇摆的设计决策，后续开发以它为准。

## 结论（默认方案）

- 本系统（`maak-redc-tool`）**只负责排队与计时**：客户提交求助、服务器记录等待时间/认领/超时、客服端展示队列，这些状态都在本系统的 SQLite 里；
- **真正的远程画面由 CrossDesk 自己完成连接**：求助端运行 CrossDesk（官方客户端或网页客户端），客服端通过 CrossDesk Web 客户端输入设备 ID/密码建立 WebRTC 会话；
- **默认使用 CrossDesk 原本的官方服务器**（`wss://api.crossdesk.cn:9099`），不需要给 CrossDesk 配置任何私有服务器；
- 本系统只把 CrossDesk Web 客户端嵌入客服工作台，并把设备凭据传给它，不参与媒体流。

```
客户电脑                     本系统服务器                    客服电脑
┌──────────────┐        ┌──────────────────┐        ┌──────────────┐
│ CrossDesk    │        │ 排队 / 计时 / 认领 │        │ 客服工作台     │
│ (官方信令)   │  HTTPS │ SQLite           │ HTTPS  │ (内嵌 CrossDesk│
│              │───────▶│                  │◀───────│  Web 客户端)  │
└──────┬───────┘        └──────────────────┘        └──────┬───────┘
       │                                                    │
       └──────────── WebRTC（CrossDesk 官方信令 + TURN）─────┘
```

因此：本系统的可用性和排队能力和 CrossDesk 的连接是两条独立链路。服务器只影响“排队/认领/记录”，不影响画面本身的质量；画面质量取决于 CrossDesk 的官方服务与两端网络。

## 实现位置

| 位置 | 作用 |
| --- | --- |
| `src/queue.js`、`src/db.js` | 队列、等待时间、认领、超时 |
| `src/server.js` `/remote/runtime-config.js` | 向嵌入的 Web 客户端注入信令地址（默认即官方地址） |
| `public/remote/` | 官方 CrossDesk Web 客户端 + 桥接脚本 |
| `desktop/` | Windows 桌面壳（同一程序可切求助端/客服端） |

## 替代方案：私有化部署 CrossDesk 信令

只有在客户明确要求“远程数据不出自己的服务器”时才用，属于**替用方案**，默认不启用。

步骤概要：

1. 按 CrossDesk 官方文档部署 `crossdesk-server` + `coturn`（参考本仓库 `deploy/` 的旧记录或上游仓库 `kunkundi/crossdesk-server`）；
2. 让 CrossDesk 客户端在「设置 → 自托管配置」里填该服务器地址与 9099 端口，并导入自签根证书（Windows：`certutil -addstore "Root" <crt>`）；
3. 本系统这边二选一：
   - 服务器 `.env` 设置 `CROSSDESK_SIGNALING_URL=wss://你的信令地址:9099`；
   - 或管理员登录客服端，在「系统设置 → 高级连接设置」里填写并保存（存 SQLite，只影响本实例，可一键恢复默认）。
4. TURN/防火墙需要额外放行 3478/TCP+UDP 与 50000-60000/UDP。

注意：

- 自建信令的证书必须被浏览器和 CrossDesk 客户端信任，否则 `wss://` 握手失败；
- 网页端通过 nginx 之类反向代理时，WebSocket 升级头必须保留；
- `localhost.run` 之类的临时隧道只能承载信令、域名会轮换，仅适合演示，不要用于交付；
- 媒体走 TURN 的 UDP 端口，和本系统的 HTTP 端口不是一回事。

## 对客户端的要求

- 求助端：安装/运行 CrossDesk，开启“允许被远程控制”，保持在线；
- 客服端：使用本系统客服工作台内嵌的 CrossDesk Web 客户端即可，无需另装 CrossDesk 桌面端；
- 两端都不需要填写私有信令地址——这是默认路径。

## 变更记录

- 初始版本：明确“服务器只管排队计时、连接交给 CrossDesk 官方服务”，私有信令降级为替用方案。
