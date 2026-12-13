# 第三方组件声明

本项目包含或链接以下第三方组件。各组件的版权归其原作者所有。

本项目自身代码以 **MIT** 协议发布（见 `LICENSE`）；下列第三方组件遵循各自的许可证，重新分发时请一并保留许可证与版权声明。

## CrossDesk Web Client

- 项目：CrossDesk Web Client
- 来源：<https://github.com/kunkundi/crossdesk-web-client>
- 许可证：GNU Lesser General Public License v3.0（LGPL-3.0）
- 本地位置：`public/remote/`
- 版权声明与完整许可证：`public/remote/LICENSE`

本仓库对上游 Web 客户端做了以下修改，以便嵌入客服工作台：

- `public/remote/index.html`：改为嵌入版页面，移除推广/统计相关脚本和元数据，保留官方客户端脚本；
- 新增 `public/remote/embed.css`：全屏布局和宿主页面样式适配；
- 新增 `public/remote/embed-bridge.js`：接收宿主页面的连接信息，自动填入设备 ID / 密码并触发官方连接流程。

这些修改文件随本仓库一起提供。若对外分发本系统，请同时保留 LGPL-3.0 许可证文本和上游来源说明，并按 LGPL-3.0 的要求提供对应源代码。

## CrossDesk

- 项目：CrossDesk
- 来源：<https://github.com/kunkundi/crossdesk>
- 许可证：GPL-3.0
- 说明：本仓库没有复制 CrossDesk 桌面客户端源码；系统通过其 Web 客户端和信令协议提供服务。部署或分发 CrossDesk 桌面客户端时，请遵守其 GPL-3.0 许可证。

## CrossDesk Server

- 项目：CrossDesk Server
- 来源：<https://github.com/kunkundi/crossdesk-server>
- 许可证：LGPL-3.0
- 说明：本仓库不包含 CrossDesk Server 源码或二进制，仅提供部署说明和配置示例。生产环境需要单独部署该项目及 Coturn。

## 本仓库自有代码

除上述第三方组件外，本仓库的排队系统、客服工作台和部署配置为项目自有代码；未另行声明开源许可证。使用、分发前请确认项目所有者的授权。
