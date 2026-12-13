# 多公司交付（多租户）

一套代码、一个服务器程序，可以分别交付给 A 公司、B 公司……每家公司：

- 有自己的服务器（自己的域名、数据库、CrossDesk 账号体系）；
- 有自己的安装包（打开就是自己公司的名字和自己的服务器，客户不需要任何配置）；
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

在 `desktop/brands/` 下新建一个 JSON（文件名随意），例如 `desktop/brands/a-company.json`：

```json
{
  "company": "A 公司",
  "appName": "A 公司远程协助",
  "serverUrl": "https://help.a-company.com",
  "role": "customer"
}
```

字段说明：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `company` | 是 | 公司名，用于窗口标题、安装目录与日志 |
| `serverUrl` | 是 | 该公司的服务器地址（只取 origin，路径/参数会丢弃） |
| `role` | 否 | `customer`（默认，求助端）或 `agent`（客服端） |
| `appName` | 否 | 窗口/托盘显示名，默认「公司名 远程协助」 |
| `allowRoleSwitch` | 否 | 默认 `false`：客户包里身份与服务器都锁定，不可修改 |
| `bundleCrossDesk` | 否 | 默认 `true`：把官方 CrossDesk 安装包打进安装目录，首次启动静默安装 |
| `executableName` | 否 | 生成的 exe 名，默认 `CrossDesk` |

品牌文件里的地址和身份会写进打包后的 `config.json`，运行时锁定：

- 不显示「身份与服务器设置」入口；
- 忽略 `HELPDESK_SERVER_URL` / `HELPDESK_ROLE` 环境变量与用户改过的配置；
- 安装包缺少 `serverUrl` 会直接报错退出，避免客户拿到一个连不上服务器的包。

## 3. 打两个包

同一个源码目录里，客户包和客服包分别构建（在 `desktop/` 目录执行）：

```bash
# 客户机安装包：锁定为求助端，客户零配置
pnpm build -- --brand brands/a-company.json

# 客服机安装包：同一套服务器，锁定为客服端
pnpm build -- --brand brands/a-company-agent.json

# 再包一层安装程序（单文件 exe，双击下一步安装）
pnpm build:installer -- --brand brands/a-company.json
pnpm build:installer -- --brand brands/a-company-agent.json
```

其中 `a-company-agent.json` 只需把 `role` 改成 `agent`（其余字段相同）。
安装程序依赖 NSIS：`winget install --id NSIS.NSIS -e`（只需一次）。

产物：

```
desktop/dist-final/a-company-customer-win32-x64/     # 客户包
  CrossDesk.exe                                       # 双击即用，首启自动装内置 CrossDesk
  config.json                                         # {"company":"A 公司","serverUrl":"https://help.a-company.com","role":"customer","locked":true,...}
  resources/crossdesk/CrossDesk-Setup.exe             # 随包内置的官方客户端（约 22MB）
desktop/dist-final/a-company-agent-win32-x64/         # 客服包
desktop/dist-final/installers/a-company-customer-Setup-0.1.0.exe   # 客户安装程序（约 150 MB）
desktop/dist-final/installers/a-company-agent-Setup-0.1.0.exe      # 客服安装程序
```

安装程序行为：按当前用户安装到 `%LOCALAPPDATA%\Programs\CrossDesk-<公司>`，创建开始菜单和桌面快捷方式、写入「应用和功能」卸载项；不需要管理员权限。卸载只删除安装目录与快捷方式，保留 `%APPDATA%` 里的用户配置（服务器地址是锁定的，卸载重装不会让客户自己改服务器）。

`config.json` 里的 `locked: true` 是交付包的关键：客户既看不到设置入口，也无法通过环境变量把客户端指向别的服务器。

## 4. 分发与验收

1. 把客户包目录压缩后发给 A 公司 → A 公司转发给自己的客户；
2. 客户解压双击 `CrossDesk.exe`：
   - 首次启动弹出「安装 CrossDesk 组件」，点“立即安装”后自动静默安装（需要 UAC 确认一次）；
   - 之后直接进入 A 公司的求助页面，不需要填任何服务器地址；
3. 验收清单（每家新公司各做一次）：
   - 客户机提交求助 → A 公司客服工作台出现排队；
   - 客服认领 → 能看到客户画面、鼠标键盘可用；
   - B 公司的客服工作台看不到 A 公司的请求（两个数据库互不相通）。

## 5. 升级与换服务器

- 服务器升级：按 DELIVERY 的更新流程更新该公司服务器，不影响其它公司。
- 客户端升级：重新用品牌文件构建、重新分发；已装客户机的 `config.json` 会被新包覆盖，地址不变。
- 换服务器地址（例如公司换域名）：修改品牌文件里的 `serverUrl` 重新打包分发，客户机无需任何操作——旧包里的地址是锁死的，必须换包。

## 6. 授权提示

内置的 CrossDesk 官方客户端是 GPL-3.0 项目。对外交付时请在安装包内附上 CrossDesk 的许可证与原项目地址（https://github.com/kunkundi/crossdesk），并保留其版权声明；如公司有合规要求，可把 `bundleCrossDesk` 设为 `false`，改为让客户自行安装官方客户端（此时首次启动不会提示安装，其余功能不受影响）。

## 7. 后续可扩展（开发手册备注）

- **公司 logo / 图标**：当前品牌包只替换公司名、产品名、服务器地址和 exe 版本信息，图标仍用统一的 `desktop/assets/app.ico`。后续按需扩展：品牌文件增加 `"icon": "brands/a-company.ico"`，由 `desktop/build.mjs` 校验后同时用于 `@electron/packager` 的 `icon`、窗口图标（`main.cjs` 的 `iconPath`/托盘图标）以及 `desktop/build-installer.mjs` 渲染 NSIS 模板时的 `ICON_FILE` 占位符（模板里已有该占位符，只要换个文件路径即可）。同一公司的求助端/客服端可以共用一张图标，也可以按 `role` 分两张。
- **安装界面定制**：NSIS 模板里还保留了 `MUI_HEADERIMAGE`、`MUI_WELCOMEFINISHPAGE_BITMAP` 等位置，等公司提供素材后再加。
- **代码签名**：正式对外交付前，给 `CrossDesk.exe` 与安装程序做代码签名，否则 SmartScreen 会提示未知发布者。
