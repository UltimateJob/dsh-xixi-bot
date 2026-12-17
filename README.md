# DSH Xixi Bot · 汐汐

[![Tests](https://github.com/UltimateJob/dsh-xixi-bot/actions/workflows/test.yml/badge.svg)](https://github.com/UltimateJob/dsh-xixi-bot/actions/workflows/test.yml)
[![Code license](https://img.shields.io/badge/code-Apache--2.0-blue)](LICENSE)
[English](README.en.md) · [下载发行包](https://github.com/UltimateJob/dsh-xixi-bot/releases)

运行在 **DeepSeek Harness（DSH）** 里的个人助手。汐汐能自己建工作区、写文件、运行命令和安排子智能体，也能跟进已有会话。连上自己的服务器后，左边聊任务，右边看她在云电脑里工作。

<p align="center">
  <img alt="动态页中的记忆、子智能体和后台进程" width="32%" src="docs/activity.png">
  <img alt="每周、每天和单次计划" width="32%" src="docs/plans.png">
  <img alt="个人偏好、桌面接管与连接器设置" width="32%" src="docs/settings.png">
</p>

截图来自隔离的 DSH Web 实例，使用示例记忆、活动记录和计划。实际显示内容取决于你的会话和已挂载的工具。

## 安装

适用于 DSH 0.3.0-rc.2 至 0.4.0 之前的版本。在 macOS 的 0.3.0-rc.3 Web 实例中完成了界面和任务派发验证。需要 Node.js 22.19 及以上、pnpm 和 DSH CLI。

```sh
git clone https://github.com/UltimateJob/dsh-xixi-bot.git
cd dsh-xixi-bot
pnpm install --frozen-lockfile
dsh plugin --profile web add "link:$PWD"
```

桌面版将命令里的 `web` 换成 `desktop`，或在插件管理页添加本地插件目录。重启对应的 DSH 实例，点左栏 **DSH Xixi Bot → 开始对话**。在对话上方点「工作台」或汐汐头像即可打开详情栏。仓库已包含构建好的 `client.js`。

从旧版 `dsh-personal-bot` 升级时，请先备份对应的 DSH 配置和数据，停用旧版后再启用 DSH Xixi Bot。两者共用会话标识、插件存储域和本地接口，请勿同时加载。浏览器中的面板宽度、已读状态和通知偏好可能需要重新设置。

## 第一次使用

- **直接交给汐汐**。试试“建一个叫周报的工作区，写一份本周进度模板，检查生成的文件”。工作区建在 `$DSH_HOME/personal-bot/home` 下。复杂任务可以由原生子智能体并行处理，执行能力取决于 DSH 挂载的工具和权限。
- **记住约定**。在「动态 → 个人记忆」点加号，写下“周报按完成、风险、待决定三项整理”。点已有记忆可编辑或移除。记忆由本人维护，汐汐能在需要时读取。
- **派发任务**。试着说“看看哪些会话还在运行，把发布清单交给负责文档的会话”。目标忙时排队，收到回执后可打开源会话、复核或继续追问。
- **跟踪进度**。在「动态」展开子智能体、后台进程、技能与 MCP、产出、查阅过的网站和来源文件。快捷操作只填入草稿。汐汐能自行安排子任务，也可以按你的要求独立完成。
- **安排跟进**。在「计划」新增一次性、每天或每周的提醒。汐汐提出的计划先存成草稿，由你启用。执行依赖运行中的 DSH，重复计划按主机时区计算。
- **管理权限**。在「设置」里选择连接器的使用范围，可接入 GitHub、GitLab、飞书、企业微信和邮箱。需要你批准的请求会出现在「动态」。桌面接管会阻止新的相关 DSH 调用，正在执行的操作可能继续完成。

## 云电脑

使用你自己的 Linux 服务器。此功能可选。实测环境为 macOS 上的 DSH Web、Ubuntu 24.04、OpenSSH 和 Chrome。远端账号需要 Python 3。插件使用 SSH 获取独立 X11 桌面的 JPEG 画面，精度为 1280 × 800。无需开放 VNC、RDP 或浏览器调试端口。

1. 为汐汐准备一个普通账号，避免使用生产机器或共享账号。安装可信来源的 Google Chrome 或 Chromium，保留浏览器沙箱。管理员可在全新的 Ubuntu 主机上运行以下命令安装桌面组件。
   ```sh
   sudo apt-get update
   sudo apt-get install --no-install-recommends xvfb xauth xdotool xterm openbox wmctrl pcmanfm dbus-x11 x11-xserver-utils python3-pil fonts-dejavu-core fonts-noto-cjk
   ```
   如需创建专用 `dsh-xixi` 用户，可在服务器审核并执行 `sudo sh scripts/setup-cloud.sh "你的 Ed25519 公钥整行"`。脚本安装桌面依赖并写入受限公钥，浏览器另行安装。请勿传入私钥。
2. 在运行 DSH 的机器上先通过 SSH 核对并信任远端主机指纹。进入 **工作台 → 设置 → 云电脑**，填写地址、端口和普通用户名。默认自动配对在本机生成或复用 `~/.ssh/dsh-xixi-bot_ed25519`，向远端账号添加公钥，验证免密连接后保存。macOS 通过系统对话框请求首次登录的密码，其他平台可使用 SSH Agent 或已有密钥。插件不接收密码。密钥为免密登录而生成，无口令，请保护好本机账号。
3. 点对话顶部的 **云电脑**。首次打开会启动专用浏览器。切换浏览器、文件管理器或终端会自动接管。接管后可点击画面、滚动和通过键盘按钮输入。点「交还汐汐」恢复助手操作。右上角可以放大或返回分栏。
4. 让汐汐“在云电脑上观察当前窗口，打开项目文档并核对标题”。远端命令和手势需要在「动态」确认。每次手势绑定一张观察画面，窗口变化时会要求重新观察。已发出的命令可能继续执行，结果不明确时请核实后再试。观察画面要求模型支持图片，手动查看无需模型。长时间任务请使用独立的作业管理器，单次远程命令限时 28 秒。

专用显示编号为 `:87`，浏览器数据和起始页位于远端 `~/.local/state/dsh-xixi/`。起始页仅在提交非网址搜索词时将其发送给 Bing。关闭视图会停止画面轮询，远端进程可以继续运行。移除配置不会删除远端文件、密钥或登录状态。如需彻底撤销，请从原账号的 `~/.ssh/authorized_keys` 中移除对应公钥，关闭远端应用并检查保存的登录信息。

## 数据和边界

- 云端截图和命令输出可能包含敏感信息，并进入对话记录及模型上下文。SSH 账号可以访问的内容决定了实际权限。界面接管只约束插件管理的调用，无法隔离其他 shell 或宿主工具。
- 这是面向单人、受信任 DSH 环境的插件。默认可以查阅和派发到当前配置中的普通会话。在 `cordis.patch.yml` 的 `personal-bot-host` 配置中可用 `allowedWorkspaceIds`、`allowedTargetSessionIds` 限制可访问范围。
- 连接器配置、记忆、偏好、计划和任务保存在 DSH 插件存储中。插件没有额外加密凭据。请保护 DSH 配置目录和访问链接，使用最小权限令牌，只在设置表单填写凭据。发到聊天或被模型读取的内容可能进入模型上下文和会话历史。
- 活动栏读取汐汐会话最近 1,500 个事件，每组最多列出 30 项。网页只显示站点，进程只展示有限的命令摘要。文件记录来自成功的文件工具调用，无法覆盖所有终端写入。状态未知时请在 DSH 中核实。
- 需要模型、工具或外部服务的功能受你的 DSH 配置和授权限制。计划送达不确定时不会盲目重发。

## 开发

```sh
pnpm run build:client
node scripts/build-client.mjs --check
pnpm test
```

修改 `src/client` 后请连同生成的 `client.js` 一起提交。使用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/v1.0.0/)。请勿在提交、议题或截图中放入真实会话、密钥和登录链接。

本地界面测试可以运行 `node scripts/dev-web.mjs --port 0`。它使用独立的临时 DSH 目录和模拟模型。可通过 `--dsh-bin` 指定 CLI，结束时运行 `node scripts/dev-web.mjs cleanup`。

## 许可证与致谢

代码和原创文档使用 [Apache License 2.0](LICENSE)，另见 [NOTICE](NOTICE)。这是独立社区项目。

角色图像、动画及衍生图标适用独立的「大肥鱼项目署名许可 1.0」。本项目裁剪、缩放了头像，提取部分动画帧并重新编码为 WebP。分发相关素材时请保留署名和完整许可。

- 作者：YunYueSama
- 仓库：[https://github.com/YunYueSama/codex-deepseek-pet](https://github.com/YunYueSama/codex-deepseek-pet)
- [素材许可全文](assets/xixi/LICENSE-YunYueSama.txt) · [第三方权利声明](THIRD_PARTY_NOTICES.md)
