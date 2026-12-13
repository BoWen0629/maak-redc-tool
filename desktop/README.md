# CrossDesk 协助台 Windows 桌面端

一个程序、两种身份。打包产物只有一个 `CrossDesk.exe`，首次启动时选择「求助端 / 客服端」，之后可以随时在菜单或托盘里切换（切换身份会重启程序）。

| 身份 | 用途 | 默认入口 |
| --- | --- | --- |
| 求助端（customer） | 客户发起远程求助 | `/help/` |
| 客服端（agent） | 客服查看队列、接入远程会话 | `/agent/` |

桌面端复用已验证的 Web 页面，外层提供原生窗口、托盘、通知、开机自启和安全的 Electron 运行环境。远程画面仍由 CrossDesk 自己建立连接（默认官方服务器），不在 Windows 内重新实现 WebRTC。

## 开发运行

需要 Node.js 24 和 pnpm。

```powershell
cd desktop
pnpm install
pnpm start
```

启动后如果没有配置身份，会先弹出设置窗口；在设置窗口里选「求助端」或「客服端」即可。也可以直接用命令指定身份：

```powershell
pnpm start:customer
pnpm start:agent
```

`desktop/config.json` 里预置了 `http://127.0.0.1:8787`，配合 `MOCK_REMOTE=1` 可以在本机把排队、认领、模拟远程画面整条链路跑起来。

## 服务器地址与身份

配置优先级（从高到低）：

1. 环境变量 `HELPDESK_SERVER_URL`、`HELPDESK_ROLE`（临时覆盖，开发调试用）
2. 用户目录 `config.json`（设置窗口里保存的值，位于 `%APPDATA%\CrossDesk 协助台\config.json`）
3. 安装包内 `config.json`（exe 同级或 `resources/config.json`）与 `resources/role.txt`（打包时可用变量预置）

### 首次启动

打包后的客户端默认不带服务器地址和身份，第一次启动会弹出**身份与服务器地址**窗口：选择身份、填写 `https://desk.example.com` 保存，程序按所选身份打开对应页面。首启未保存就关闭窗口会直接退出，避免出现“半配置”状态。

之后可以通过菜单「文件 → 身份与服务器设置…」或托盘同名菜单项再次打开设置窗口修改身份或服务器地址。

### 打包时预置

给客户交付时可以把地址和身份直接打进安装包，最终用户完全不需要配置：

```powershell
$env:DESKTOP_SERVER_URL = "https://desk.customer.com"
$env:DESKTOP_ROLE = "customer"   # 可选：customer 或 agent
pnpm build
```

不设置这两个变量就打包，则会得到「首次启动让用户选择身份并填写地址」的通用版本。

### 交付给不同公司（品牌包）

同一套代码可以给 A 公司、B 公司分别出包：每家公司用自己的服务器，客户机打开即用、不需要配置。品牌文件放在 `desktop/brands/`，例如：

```json
{
  "company": "A 公司",
  "appName": "A 公司远程协助",
  "serverUrl": "https://help.a-company.com",
  "role": "customer"
}
```

```powershell
pnpm build -- --brand brands/a-company.json          # 客户包：锁定求助端、地址不可改
pnpm build -- --brand brands/a-company-agent.json    # 客服包：同一服务器，role 改 agent
```

品牌包会把地址/身份写进 `config.json` 并标记 `locked: true`：运行时隐藏「身份与服务器设置」，忽略 `HELPDESK_SERVER_URL`/`HELPDESK_ROLE` 与用户改动，缺少地址的包会直接报错退出。默认还会把官方 CrossDesk 安装包放进 `resources/crossdesk/`，客户机首次启动时提示一键静默安装（`bundleCrossDesk: false` 可关闭）。

完整流程（服务器部署、验收、升级、GPL 提示）见 [docs/MULTI-TENANT.md](../docs/MULTI-TENANT.md)。

## 打包

```powershell
cd desktop
pnpm build
```

输出：

```text
desktop/dist-final/CrossDesk-win32-x64/
 └── CrossDesk.exe
```

品牌包的输出目录是 `desktop/dist-final/<公司>-<身份>-win32-x64/`，exe 文件名与产品名取品牌配置里的 `appName`。

### 打包成安装程序（单文件 exe）

交付给客户时建议再包一层安装程序，双击即可下一步安装，自带开始菜单/桌面快捷方式和卸载项：

```powershell
winget install --id NSIS.NSIS -e      # 只需装一次（makensis）
pnpm build:installer -- --brand brands/a-company.json
# 或包装已有的打包产物：
pnpm build:installer -- --app-dir dist-final/company-customer-win32-x64
```

产物在 `desktop/dist-final/installers/<公司>-<身份>-Setup-<版本>.exe`（约 150 MB，含内置的 CrossDesk 组件）。安装到 `%LOCALAPPDATA%\Programs\CrossDesk-<公司>`，按当前用户安装、不需要管理员；卸载程序会清理安装目录和快捷方式，保留 `%APPDATA%` 下的用户配置。静默安装：`Setup.exe /S /D=C:\path`。

首次运行 Windows SmartScreen 可能提示未知发布者，正式发布前需要代码签名。

## 读取 CrossDesk 设备信息

求助端表单提供「读取本机 CrossDesk 信息」，按两步取数：

1. **读本机配置缓存（默认路径，无弹窗、不需要管理员）**：扫描 `%LOCALAPPDATA%\CrossDesk\cache`、`%LOCALAPPDATA%\CrossDesk`、`%APPDATA%\CrossDesk`（最多 3 层、80 个配置文件），从中找 9 位设备 ID 与 6 位连接密码。
2. **兜底：窗口自动点击**：缓存里没有时，才用管理员权限运行 `identity-helper.ps1`，在 CrossDesk 窗口里点「复制设备 ID / 密码」读取。

两步都失败时会返回合并后的原因；此时仍可手动填写 9 位设备 ID 和 6 位连接密码，不影响提交求助。

要求：本机已安装并至少启动过一次官方 CrossDesk 客户端，且已开启「允许被远程控制」。

## 行为说明

- 关闭窗口默认隐藏到托盘，不会中断客户排队心跳或客服 SSE 连接；真正退出用托盘菜单或 `Ctrl+Q`
- 服务器连不上时显示离线页，5 秒自动重试，也可以点「立即重试」
- 客户进入「客服已接入」或会话结束时会收到 Windows 通知；客服端远程会话建立时也会收到通知
- 菜单「文件 → 开机自动启动」写入用户配置，打包态同时注册登录项
- 页面使用 `contextIsolation`、`sandbox`，不开启 Node 注入；外部链接交给系统浏览器
- 远程页面只允许访问 `serverUrl` 同源资源，导航到其他域名会被拦截

## 前置条件

客户电脑需要安装并运行官方 CrossDesk 客户端，开启允许被控，取得 9 位设备 ID 和连接密码。品牌包默认内置官方安装程序，首次启动会自动安装；通用包或设置 `bundleCrossDesk: false` 时需要手动安装。本程序只负责求助/客服工作台与排队计时，不替代 CrossDesk 被控端，也不需要给 CrossDesk 另外配置服务器（私有化部署是可选的替用方案，见根目录 `docs/remote-connection.md`）。

## 排错

### 从 DSH / IDE 内嵌终端启动 Electron 时窗口起不来（进程立刻退出，退出码 9）

部分终端环境（例如 DSH 的 agent 终端）会继承 `ELECTRON_RUN_AS_NODE=1`，Electron 启动后会退化成普通 Node 进程，`electron .` 直接 exit 9。启动前先清掉该变量：

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
pnpm start
```

自己的 PowerShell 窗口默认没有这个变量，不需要处理。
