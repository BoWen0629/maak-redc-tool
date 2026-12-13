# 多公司交付（多租户）

一套代码、一个服务器程序，可以分别交付给 A 公司、B 公司……每家公司：

- 有自己的服务器（自己的域名、数据库、CrossDesk 账号体系）；
- 有自己的安装包（打开就是自己公司的名字，客户不需要任何配置）；
- 互不相通：A 公司的客户只会排到 A 公司的客服。

## 1. 先给公司部署服务器

按 [DELIVERY.md](DELIVERY.md) 在该公司的服务器上执行一次：

```bash
node scripts/install.mjs --domain help.a-company.com   # 生成配置
# 按输出步骤安装依赖、systemd 服务、nginx（或 docker compose up -d）
```

部署完确认 `https://help.a-company.com/healthz` 返回 `{"ok":true,...}`，并记下：

- 客服工作台：`https://help.a-company.com/agent/`
- 求助网页：`https://help.a-company.com/help/`
- 管理员账号：安装向导生成或 `--admin-user/--admin-password` 指定

CrossDesk 默认用官方服务器，不需要这家公司另建信令；只有当公司明确要求私有化 CrossDesk 时，才按 [remote-connection.md](remote-connection.md) 的「替代方案」启用。

## 2. 写一份公司品牌配置

### 2.1 用程序里的「管理员」模式（推荐）

桌面客户端启动时会显示三张卡片：求助端 / 客服端 / 管理员。选「管理员」进入品牌配置界面，可以直接：

- 改**公司名称**（写进窗口标题、安装包发布者、开始菜单）；
- 上传**公司 Logo**（PNG/ICO，PNG 会自动转成 Windows 图标）；
- 改**安装包 / 快捷方式名称**；
- 填公司**服务器地址**并勾选「锁定服务器地址」，客户安装后零配置；
- 点「导出品牌配置…」，得到 `brands/<名字>.json` 和配套的 `<名字>-logo.ico`。

然后在源码目录里一条命令打包（自动完成：按品牌打包 → 签名主程序 → 生成安装程序 → 签名安装包）：

```bash
cd desktop
pnpm brand -- --brand brands/<名字>.json
# 服务器地址还没定？先建成模板包，客户首启时只填地址：
pnpm brand -- --brand brands/<名字>.json --skip-sign   # 不签名试跑
```

产物在 `desktop/dist-final/installers/<安装包名>-Setup-1.0.0.exe`。

> 管理员模式只在本机开发/模板包里出现；客户使用的完全锁定安装包不会显示这张卡片（如需强制打开，设置环境变量 `DESKTOP_ADMIN=1` 后启动）。

### 2.2 手写品牌 JSON

在 `desktop/brands/` 下新建一个 JSON（文件名随意），例如 `desktop/brands/a-company.json`：

```json
{
  "company": "A 公司",
  "appName": "A 公司远程协助",
  "serverUrl": "https://help.a-company.com",
  "role": "customer"
}
```

也可以先不填服务器地址（`brands/example.json` 就是这种模板包），安装后由客户在首启界面填写：

```json
{
  "company": "A 公司",
  "appName": "A 公司远程协助",
  "serverUrl": "",
  "lockServer": false,
  "role": "customer"
}
```

字段说明：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `company` | 是 | 公司名，用于窗口标题、安装目录与日志 |
| `serverUrl` | 否 | 该公司服务器地址（只取 origin）。留空则首启填写；正式交付建议填好 |
| `role` | 否 | `customer`（默认，求助端）或 `agent`（客服端） |
| `appName` | 否 | 窗口/托盘显示名，默认「公司名 远程协助」 |
| `allowRoleSwitch` | 否 | 默认 `false`：身份与服务器都锁定，不可修改 |
| `lockRole` | 否 | 默认 `true`：锁定身份；设为 `false` 允许客户切换求助端/客服端 |
| `lockServer` | 否 | 默认「有 serverUrl 就锁定」；显式 `false` 表示允许首启/菜单里改服务器 |
| `bundleCrossDesk` | 否 | 默认 `true`：把官方 CrossDesk 安装包打入安装目录，首启静默安装 |
| `executableName` | 否 | 生成的 exe 名，默认 `CrossDesk` |
| `installerName` | 否 | 安装包与快捷方式显示名，默认等于 `appName` |
| `icon` | 否 | 公司图标，`.ico` 文件；相对品牌 JSON 的目录。管理员模式导出的文件会自动带上 |

三种交付形态：

| 形态 | 品牌配置 | 客户体验 |
| --- | --- | --- |
| 完全锁定（推荐） | 填 `serverUrl` | 安装打开即用，无任何配置入口 |
| 模板包 | `serverUrl` 留空 | 首启只填公司服务器地址，身份固定 |
| 可切换 | `allowRoleSwitch: true` | 首启选择身份与服务器，之后可在菜单切换 |

锁定逻辑：

- 锁定服务器时，忽略 `HELPDESK_SERVER_URL` 环境变量与用户配置，菜单里没有「服务器地址」入口；
- 锁定身份时，忽略 `HELPDESK_ROLE` 与用户配置，菜单里没有「身份设置」入口；
- 两者都锁定时，安装包缺少地址会在启动时报错退出，避免客户拿到连不上的包。

## 3. 打两个包

同一个源码目录里，客户包和客服包分别构建（在 `desktop/` 目录执行）：

```bash
# 客户机安装包：品牌文件里已填好地址 → 客户零配置
pnpm build -- --brand brands/a-company.json

# 或者模板包：打包时不写地址，安装后首启填写
pnpm build -- --brand brands/a-company.json --server-url https://help.a-company.com

# 客服机安装包：同一套服务器，role 改为 agent 的品牌文件
pnpm build -- --brand brands/a-company-agent.json

# 再包一层安装程序（单文件 exe，双击下一步安装）
pnpm build:installer -- --brand brands/a-company.json
pnpm build:installer -- --brand brands/a-company-agent.json

# 代码签名（自签名证书，首次运行自动生成并导出 .cer）
pnpm sign -- --app-dir dist-final/a-company-customer-win32-x64
pnpm sign -- --files dist-final/installers/a-company-customer-Setup-1.0.0.exe
```

`--server-url` 用于「品牌文件保持模板状态、打包时再填地址」的场景；它等价于在品牌 JSON 里写 `serverUrl`，并自动锁定服务器。

安装程序依赖 NSIS：`winget install --id NSIS.NSIS -e`（只需一次）。

产物：

```
desktop/dist-final/a-company-customer-win32-x64/     # 客户包
  CrossDesk.exe                                       # 双击即用，首启自动装内置 CrossDesk
  config.json                                         # 见下方示例
  resources/crossdesk/CrossDesk-Setup.exe             # 随包内置的官方客户端（约 22MB）
desktop/dist-final/installers/a-company-customer-Setup-1.0.0.exe   # 客户安装程序（约 150 MB）
```

完全锁定的 `config.json`：

```json
{"company":"A 公司","appName":"A 公司远程协助","serverUrl":"https://help.a-company.com","role":"customer","locked":true,"lockRole":true,"lockServer":true,"closeToTray":true}
```

模板包（`serverUrl` 留空）的 `config.json`：

```json
{"company":"A 公司","appName":"A 公司远程协助","serverUrl":"","role":"customer","locked":false,"lockRole":true,"lockServer":false,"closeToTray":true}
```

安装程序行为：按当前用户安装到 `%LOCALAPPDATA%\Programs\CrossDesk-<公司>`，创建开始菜单和桌面快捷方式、写入「应用和功能」卸载项；不需要管理员权限。卸载只删除安装目录与快捷方式，保留 `%APPDATA%` 里的用户配置。

## 4. 分发与验收

1. 把安装程序（或客户包目录）发给 A 公司 → A 公司转发给自己的客户；
2. 客户安装后双击运行：
   - 模板包：首启界面只要求填公司服务器地址（例如 `https://help.a-company.com`），身份已固定；
   - 完全锁定包：直接进入 A 公司的求助页面，不需要填任何地址；
   - 首次启动若没有 CrossDesk，会弹「安装 CrossDesk 组件」，点“立即安装”后自动静默安装（需 UAC 确认一次）；
3. 验收清单（每家新公司各做一次）：
   - 客户机提交求助 → A 公司客服工作台出现排队；
   - 客服认领 → 能看到客户画面、鼠标键盘可用；
   - B 公司的客服工作台看不到 A 公司的请求（两个数据库互不相通）。

## 5. 升级与换服务器

- 服务器升级：按 DELIVERY 的更新流程更新该公司服务器，不影响其它公司。
- 客户端升级：重新用品牌文件构建、重新分发；已装客户机的 `config.json` 会被新包覆盖，地址不变（除非新包改成了模板包）。
- 换服务器地址：修改品牌文件里的 `serverUrl`（或用 `--server-url`）重新打包分发。完全锁定的旧包改不了地址，必须换包；模板包可以让客户在「服务器地址…」菜单里自行修改。

## 6. 授权提示

内置的 CrossDesk 官方客户端是 GPL-3.0 项目。对外交付时请在安装包内附上 CrossDesk 的许可证与原项目地址（https://github.com/kunkundi/crossdesk），并保留其版权声明；如公司有合规要求，可把 `bundleCrossDesk` 设为 `false`，改为让客户自行安装官方客户端（此时首次启动不会提示安装，其余功能不受影响）。

## 7. 代码签名（自签名）

未签名的 exe 在 Windows 上会显示「未知发布者」。当前用自签名证书：

```bash
cd desktop
pnpm sign -- --app-dir dist-final/a-company-customer-win32-x64     # 先签应用主体
pnpm build:installer -- --brand brands/a-company.json              # 再生成安装程序
pnpm sign -- --files dist-final/installers/a-company-customer-Setup-1.0.0.exe
```

首次运行会：

- 在当前用户证书存储里创建代码签名证书（主题 `CN=CrossDesk Helpdesk Delivery`，3 年有效）；
- 导出 `desktop/signing/codesign.pfx`（含私钥，**不要外发**）与 `desktop/signing/codesign.cer`（公钥证书，分发给客户）；
- 给目标 exe 做 SHA256 签名并带 DigiCert 时间戳。

客户机信任步骤（自签名必须做，否则仍提示未知发布者）：

1. 把 `codesign.cer` 发给客户，双击 → 「安装证书」→ 本地计算机 → 放入「受信任的根证书颁发机构」；
2. 同一个证书再导入一次到「受信任的发布者」；
3. 重新运行安装程序，属性 → 数字签名 显示「此数字签名正常」。

Windows 首次运行仍可能出现 SmartScreen 蓝色提示（它独立于证书信任，取决于下载量/声誉），点「更多信息 → 仍要运行」即可。要彻底消除提示，需要购买公共 CA 的代码签名证书（或 EV 证书），把 `codesign.pfx` 换成正式证书后重复上面的签名命令即可。

## 8. 后续可扩展（开发手册备注）

- **公司 logo / 图标**：当前品牌包只替换公司名、产品名、服务器地址和 exe 版本信息，图标仍用统一的 `desktop/assets/app.ico`。后续按需扩展：品牌文件增加 `"icon": "brands/a-company.ico"`，由 `desktop/build.mjs` 校验后同时用于 `@electron/packager` 的 `icon`、窗口图标（`main.cjs` 的 `iconPath`/托盘图标）以及 `desktop/build-installer.mjs` 渲染 NSIS 模板时的 `ICON_FILE` 占位符（模板里已有该占位符，只要换个文件路径即可）。同一公司的求助端/客服端可以共用一张图标，也可以按 `role` 分两张。
- **安装界面定制**：NSIS 模板里还保留了 `MUI_HEADERIMAGE`、`MUI_WELCOMEFINISHPAGE_BITMAP` 等位置，等公司提供素材后再加。
