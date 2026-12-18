# Chromium 桌面 HTTPS 代理

面向 Windows x64 和 Apple Silicon Mac 的源码补丁。基于 [Chromium 0a02ae1](https://github.com/chromium/chromium/commit/0a02ae1f340f977435f8733bd05012a76919c41d)。定制浏览器仍需要完整编译。

## 直接使用

- [服务端部署与账号管理](server/README.md)提供 Linux x64 的 Caddy 网关，支持标准 HTTPS 代理。
- [桌面客户端](client/README.md)使用独立个人资料启动已安装的浏览器，支持 Windows x64 和 Apple Silicon Mac。无需编译完整 Chromium。
- 运行 Actions 的 Build gateway and desktop launchers 可生成三个发行包。构建任务不包含真实域名或用户密码，也不部署在线服务。

## 定制 Chromium 的两种配置方式

**浏览器设置**。在定制版的「设置 → 系统」打开 HTTPS 代理，填写形如 `https://proxy.example.com:443` 的地址，选择「保存并启用」。选择「恢复系统设置」只清除本功能保存的配置。地址写入当前个人资料的代理偏好，不修改操作系统。页面显示的是配置状态，不代表服务器可达。

**严格启动**。定制版以 `--require-https-proxy` 启动时从环境变量 `CHROMIUM_HTTPS_PROXY` 读取同格式地址。地址缺失、无效，或与禁用代理、自动发现、PAC、绕过列表或其他代理地址冲突时拒绝启动。此时设置页只读。启动检查仅作用于新的浏览器主进程，请使用独立用户目录并先退出旧实例。原版浏览器不会识别这个开关。

- 地址只接受 ASCII 主机名或标准点分十进制 IPv4，以及 1 至 65535 的十进制端口。拒绝账号密码、路径、代理列表、直连备选和 IPv6 字面量。地址本身不是秘密，可能出现在个人资料或进程参数中。
- 代理要求认证时使用 Chromium 原生登录框。保存和自动填充取决于浏览器密码管理器、用户选择和策略。设置页提供密码管理入口，不另外收集或存储密码。恢复系统设置不会删除密码管理器内的记录。
- 遇到策略、扩展、启动参数、其他来源的代理设置或不受支持的个人资料时，编辑器会锁定。保存时重新检查当前值，避免旧标签页覆盖新配置。
- 保留 Chromium 的 TLS、HTTP CONNECT、隐式本地地址例外和策略优先级。没有实现系统级断网保护，也不保证 DNS、WebRTC 或其他路径都经由代理。

## 编译前验证

[Windows 与 macOS 的检查记录](https://github.com/arklee/chromium-private/actions/runs/50226408384)包括九份固定版本文件的补丁应用与逐字节撤回、界面绑定检查、模拟 WebUI 通信的状态测试，以及两端预装 Chrome 的九项回环测试。公开工作流 Desktop HTTPS proxy tests 默认关闭独立 C++ 编译，默认只测 Windows，可勾选 include_mac。

九项分别覆盖直连对照、HTTPS 代理、代理证书错误、目标证书错误、握手前断开、认证失败、认证成功、已建立隧道重置、个人资料保存后重启。最后一项直接写入临时配置文件，再启动两次浏览器。测试仅对临时测试公钥使用证书例外，认证测试只发送随机测试凭据。未测试正式 CA、凭据实际入库、真实公网和安装器。tests/results-linux.jsonl 是早期六项测试的历史记录。

Windows 本地回归需要 Node.js 24 和 OpenSSL 3。双击 Windows-test.cmd 测试本机 Chrome，或拖入浏览器可执行文件。完整构建模板另加定制版专用测试，验证三类启动拒绝、真实设置页操作、跨重启访问、严格模式锁定和恢复系统设置。

## 准备源码

运行器要求见[构建计划](Chromium-proxy-plan.md)。在目标系统先安装 Git、depot_tools 和对应工具链，确保运行账号能使用 Python 3.10 以上版本。准备脚本需要联网下载 Chromium 及依赖，目标须为空目录，建议先预留 150 至 200 GB 可用空间，实际占用取决于版本和构建选项。

1. 使用 `python3 -B chromium/prepare.py D:\cr` 准备 Windows 工作区，Mac 可用 `python3 -B chromium/prepare.py ~/cr`。脚本固定版本，关闭常规同步钩子，检查补丁后停止，不运行 GN 或 Ninja。已有干净源码树时可从 src 目录调用本项目的 `chromium/overlay.py --check`，无需重新下载。
2. `chromium/startup.patch` 与 `chromium/required_https_proxy.h` 共同构成补丁。直接使用构建模板时不要预先打补丁。需要单文件时可用 Python 调用 `overlay.patch()` 获取完整字节，或在支持二进制重定向的终端将 `python3 -B chromium/overlay.py --export` 输出保存为补丁。
3. 完整构建模板 ci/chromium.yml.example 在公开仓库中不生效。仅在受信任的私有构建仓库使用，仓库需包含同版本的 chromium 和 tests 目录。将运行器环境变量 CHROMIUM_SRC 指向准备好的 src 目录。显式启动完整构建后，模板才会同步、执行钩子、应用补丁、生成构建文件、编译、撤回补丁并测试产物。强制中断后应检查源码树。签名和 Apple 公证尚未配置。

## 在自己的电脑构建定制浏览器

Windows 32 GB 可以先用 3 个并行任务，Mac 48 GB 可以先用 5 个。实际占用还取决于链接器和后台程序。设置并行数不会限制进程总内存。编译前确保 Git、depot_tools、Python 3.10+、Node.js 24、OpenSSL 3 和对应平台工具链就绪。Windows 在运行 depot_tools 前设置 DEPOT_TOOLS_WIN_TOOLCHAIN 为 0，优先使用本机 Visual Studio。请使用专用工作目录并保留增量输出。

在完成上面的 prepare.py 准备步骤后，可以从本项目目录执行以下命令进行预检，不会启动编译。

- Windows 用 `python3 -B chromium/local.py D:\cr\src`
- Apple Silicon Mac 用 `python3 -B chromium/local.py ~/cr/src`

在同一命令末尾增加 `--build` 才会运行钩子、应用补丁、生成 GN 文件、编译、撤回补丁并验证定制版本。增加 `--jobs 2` 可降低并行度。输出目录在 Chromium 的 out/CIWin 或 out/CIMac。重复构建不要重新运行 prepare.py。Windows 产物是 mini_installer.exe，Mac 是 Chromium.app。本机编排脚本已通过模拟测试，完整 Chromium 编译与新设置页验收待目标主机验证。
