# CrossDesk Windows 双端

这是 CrossDesk 协助台的 Windows 桌面壳，包含两个独立应用：

| 应用 | 角色 | 默认入口 |
| --- | --- | --- |
| CrossDesk 求助端 | 客户发起远程求助 | `/help/` |
| CrossDesk 客服端 | 客服查看队列、接入远程会话 | `/agent/` |

桌面端复用已验证的 Web 页面，外层提供原生窗口、托盘、后台心跳、通知和安全的 Electron 运行环境。远程画面仍使用官方 CrossDesk Web 客户端，不在 Windows 内重新实现 WebRTC。

## 开发运行

需要 Node.js 24 和 pnpm。

```powershell
cd desktop
pnpm install
pnpm start:customer
pnpm start:agent
```

两个命令可以同时开，分别模拟客户和客服。

## 服务器地址

客户端不再绑死任何服务器，按优先级读取：

1. 环境变量 `HELPDESK_SERVER_URL`（临时覆盖，开发调试用）
2. 用户目录 `config.json`（在设置窗口里保存的地址，位于 `%APPDATA%\CrossDesk 求助端\config.json` / `%APPDATA%\CrossDesk 客服端\config.json`）
3. exe 同级 `config.json`（随安装包分发；为空表示首次启动时询问）

### 首次启动

打包后的客户端如果 `config.json` 里的 `serverUrl` 为空（默认如此），第一次启动会弹出**设置服务器地址**窗口，填好 `https://desk.example.com` 保存即可，之后从托盘「设置服务器地址…」或菜单「文件 → 设置服务器地址…」都能随时修改。

### 打包时预置服务器地址

给客户交付时可以把地址直接打进安装包，最终用户完全不需要配置：

```powershell
$env:DESKTOP_SERVER_URL = "https://desk.customer.com"
pnpm build
```

不设置该变量就打包，则会得到一个「首次启动让用户填写地址」的通用版本。

### 开发

`desktop/config.json` 保留 `http://127.0.0.1:8787`，`pnpm start:customer` / `pnpm start:agent` 直接连本地服务，不会弹设置窗口。

也支持临时覆盖：

```powershell
$env:HELPDESK_SERVER_URL = "https://help.example.com"
pnpm start:customer
```

## 打包

```powershell
cd desktop
pnpm build
```

输出：

```text
desktop/dist-final/CrossDesk-Customer-win32-x64/
desktop/dist-final/CrossDesk-Agent-win32-x64/
```

每个目录里的 `CrossDesk-Customer.exe` / `CrossDesk-Agent.exe` 可以直接运行。首次运行 Windows SmartScreen 可能提示未知发布者，正式发布前需要代码签名。

## 自动读取 CrossDesk 设备信息

求助端表单提供“读取本机 CrossDesk 信息”：

- 需要本机已打开 CrossDesk 并登录
- `identity-helper.ps1` 会读取 CrossDesk 窗口中的设备 ID 和连接密码
- 求助端已声明 `requireAdministrator`，启动时 Windows 会请求一次管理员权限
- 允许后读取 CrossDesk 不需要再次确认 UAC；客服端保持普通权限运行

读取失败时仍可手动填写 9 位设备 ID 和 6 位连接密码，不影响提交求助。

## 行为说明

- 关闭窗口默认隐藏到托盘，不会中断客户排队心跳或客服 SSE 连接
- 真正退出请使用托盘菜单或 `Ctrl+Q`
- 客服端和求助端分别使用独立的 Electron 用户目录，登录状态、匿名客户 token 和页面缓存互不干扰
- 客户进入“客服已接入”或会话结束时会收到 Windows 通知
- 客服端远程会话建立时也会收到通知
- 页面使用 `contextIsolation`、`sandbox`，不开启 Node 注入；外部链接交给系统浏览器
- 远程页面只允许访问 `serverUrl` 同源资源，导航到其他域名会被拦截

## 前置条件

客户电脑仍需安装并运行官方 CrossDesk 客户端，开启允许被控，取得 9 位设备 ID 和连接密码。Windows 客户端本身只负责求助/客服工作台，不替代 CrossDesk 被控端。

客服端的远程画面依赖服务器已经部署好的 CrossDesk 信令和 TURN；当前测试环境见根目录 `README.md`。

## 排错

### 从 DSH / IDE 内嵌终端启动 Electron 时窗口起不来（进程立刻退出，退出码 9）

部分终端环境（例如 DSH 的 agent 终端）会继承 `ELECTRON_RUN_AS_NODE=1`，Electron 启动后会退化成普通 Node 进程，`electron .` 直接 exit 9。启动前先清掉该变量：

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
pnpm start:customer
```

自己的 PowerShell 窗口默认没有这个变量，不需要处理。
