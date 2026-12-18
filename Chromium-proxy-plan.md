# Chromium 加密代理研究与构建计划

Windows x64 优先，macOS Apple Silicon 作为可选目标。Linux 暂缓，仅保留此前的基线记录。分发方式和预算尚未指定。范围包括上游设计比较、代理连接安全和构建验证。没有对任何实际网络审查系统做测试。

## 桌面构建顺序

1. 使用固定版本和自动补丁先在 Windows x64 上构建 Chromium，确认安装包可在干净的 Windows 测试机启动。记录首次与增量构建时间，再复测代理、证书错误与断线行为。Windows 通过后再验证 macOS。
2. macOS 首轮假设使用 Apple Silicon，独立手动触发，不阻塞 Windows。先在本机测试应用包。若需 Intel 或通用包，再单独评估。两个平台均未配置发布签名或 Apple 公证。
3. Windows 主线当前要求 VS 2026、桌面 C++、MFC/ATL、Windows 11 SDK 10.0.28000.2270 及调试工具 10.0.26100.3323 或更高。至少 100 GB 空闲 NTFS。macOS 使用 APFS、Xcode 和匹配的 macOS SDK。固定版本后以对应提交的文档为准。建议安装工具链后先预留 150 至 200 GB，实际峰值随版本变化。32 GB Windows 默认 3 个并行任务，48 GB Mac 默认 5 个。如遇内存压力可调低 jobs_limit，保留原输出目录做增量构建。
4. [Windows 官方说明](https://chromium.googlesource.com/chromium/src/+/main/docs/windows_build_instructions.md) · [Mac 官方说明](https://chromium.googlesource.com/chromium/src/+/main/docs/mac_build_instructions.md)

### GitHub Actions 完整构建模板

构建模板 ci/chromium.yml.example（复制到私有仓库的 .github/workflows/chromium.yml） 仅供受信任的私有仓库手动运行。将文件置于默认分支，使用专用自托管机器，保留系统和架构默认标签，添加 chromium 标签。Windows 需要 PowerShell 7。运行器服务账号需能直接调用 Git 和 depot_tools，预先在短路径准备独立的 gclient 工作区，设置 CHROMIUM_SRC 指向其中的 src。不要指向日常开发目录，工作流会同步依赖并重写专用输出目录的构建参数。

提前检出并审查目标版本，手动输入对应的完整小写提交 SHA。主仓库必须干净，依赖和构建工具由专机维护。默认只运行 Windows，产物保留五天。此流程要求运行器已检出 chromium/revision 指定的提交。构建时自动应用仓库内的启动补丁。完整编译尚待在目标机器执行。

## 编译前进度

两端已通过补丁检查、设置页模拟测试和预装 Chrome 的九项回归。完整的启动与设置页补丁尚未编译。新构建机可通过 chromium/prepare.py 下载固定源码，实际大容量工作区和本机工具链仍需在目标机验证。详见 [README](README.md)。

## 设计评审

| 观察位置 | NaiveProxy | Xray VLESS + TLS / Vision |
|---|---|---|
| 外层握手 | 使用 Chromium 网络栈，减少重写 TLS 和 HTTP 所产生的实现差异。版本与配置仍有影响。 | TLS 传输可选 uTLS 来模拟 ClientHello。握手相似不能说明后续 HTTP 行为一致。 |
| 建立隧道 | HTTP/2 或 HTTP/3 CONNECT。双方协商扩展，普通代理兼容路径不具备全部扩展。 | VLESS 负责用户和目标信息。普通 TLS 传输仍会承载网站 TLS。Vision 是另一个可选流控模式。 |
| 长度和方向 | 对 CONNECT 头、早期双向负载和部分流结束行为分别处理。流读写、TLS 记录和 IP 包没有一一对应关系。 | Vision 识别内层 TLS 状态，对早期数据做填充和分段。 |
| 长连接 | HTTP/2 可以混合多个流，单个活跃流时收益有限。嵌套仍在。 | 对满足条件的内层加密数据，双方切换至直接复制。未满足条件时不能假定去除了外层。 |
| 服务端 | 前端应用处理未认证访问。它解决的主动探测问题独立于被动长度分析。 | VLESS 入站可配置回落。它与 Vision 数据转发是独立能力，本次不考虑 REALITY。 |

不能把上游设计目标当成识别率数据。NaiveProxy 自己指出流终止处理可能增加窗口更新。Vision 的直接复制也不是标准 CONNECT 功能。一个共享的 HTTP/2 连接同时承载许多流，单流不能自行停止连接级 TLS。不要将两个体系直接叠加。

## 基线记录

Debian Chromium 156.0.8078.79，临时用户目录，本机回环 HTTPS 代理和 HTTPS 测试站。测试代理只放行 example.test:443 到本机目标。使用临时自签证书和限定测试公钥的证书例外。代理观察到 h2、TLS 1.3、CONNECT，目标站观察到 TLS 1.3 和 /、/test-ok.png、/favicon.ico 请求。图片路径只出现在测试 HTML 内。页面导出超时，进程退出码 1。网络路径已确认，当时自动化退出未通过。没有验证正常证书信任、实际公网延迟、并发复用或可识别性。

## 第二轮基线

改用独立临时配置和浏览器调试接口判断渲染结果并正常退出。直连对照、HTTP/2 CONNECT 成功、代理和站点各自不受信任、握手前断线、407 认证挑战共六项连续两轮通过。Linux 仅作为现有验证环境。Windows 与 Mac 实测仍待运行。优先顺序见 README.md。

## 后续里程碑与验收

1. **完成自动化基线**。使用独立测试 CA，验证正常页面、过期证书、错误域名、认证失败与代理断线。浏览器必须正常退出。用客户端、代理和目标站三方日志核对，失败场景不得意外直连。日志排除凭据和正文。
2. **量化代价**。相同浏览器版本、站点和网络条件下对比直连与 HTTPS 代理。分别覆盖短页面、并行资源和长下载，区分冷启动与连接复用。每组至少 30 次，报告首字节延迟中位数和 P95、吞吐、CPU、传输字节与连接数。单独测 DNS、WebRTC、QUIC 的覆盖范围。不要由性能数据推断能否被识别。
3. **决定修改范围**。先验证原生代理配置能否覆盖需求。列出必须修改浏览器的功能和对应回归测试。若要改变隧道语义，先单独评审两端兼容性、证书验证与故障行为。保留上游安全更新路径。
4. **构建试跑**。固定 Chromium 版本，补丁与流水线独立存放。标准托管运行器做轻量校验。大型托管或专用自托管运行器做完整构建。依次记录同步、编译、链接、测试、打包耗时和磁盘峰值，再测一次单文件增量构建。首次构建通过后才安排持续构建。持久化机器只运行可信任务，签名密钥与编译任务隔离。

## 上游依据

- [NaiveProxy 设计和局限](https://github.com/klzgrad/naiveproxy/blob/master/README.md) 与 [连接层](https://github.com/klzgrad/naiveproxy/blob/master/src/net/tools/naive/naive_connection.cc)
- [Xray Vision](https://github.com/XTLS/Xray-core/blob/main/proxy/proxy.go) 与 [TLS 层](https://github.com/XTLS/Xray-core/blob/main/transport/internet/tls/tls.go)
- [Chromium 代理说明](https://chromium.googlesource.com/chromium/src/+/main/net/docs/proxy.md) 与 [Linux 构建要求](https://chromium.googlesource.com/chromium/src/+/main/docs/linux/build_instructions.md)
- GitHub Actions [标准规格](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)、[大型规格](https://docs.github.com/en/actions/reference/runners/larger-runners)、[作业限制](https://docs.github.com/en/actions/reference/limits)
