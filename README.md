# Chromium 桌面 HTTPS 代理

第一版为 Windows 和 macOS 提供可选的启动检查，基于 [Chromium 0a02ae1](https://github.com/chromium/chromium/commit/0a02ae1f340f977435f8733bd05012a76919c41d)。仓库保存增量补丁、测试和构建工具。尚未发布安装包。

## 配置与边界

定制版启动时同时指定 `--require-https-proxy` 和环境变量 `CHROMIUM_HTTPS_PROXY`，变量值形如 `https://proxy.example.com:443`。地址只能包含 ASCII 主机名或标准点分十进制 IPv4 和明确端口。暂不支持 IPv6 字面量、路径、账号密码、代理列表或直连备选。由 Chromium 处理代理认证挑战。地址会出现在浏览器进程的启动参数中，请勿写入密钥。

启用后，缺少地址、无效地址、自动发现、PAC、绕过列表、禁用代理或不同的显式代理均使启动失败。未启用时保持上游默认行为。改动只对新启动的浏览器主进程有效。使用独立用户目录，切换配置前退出旧实例。原版 Chrome 会忽略这个新开关，请勿依赖它保护原版浏览器。

单一代理规则仍受 Chromium 的隐式本地地址例外、策略、扩展和其他网络路径影响。没有实现系统级断网保护。未改变 TLS、CONNECT 或代理服务器协议。

## 验证与构建

公开工作流在两端编译独立 C++ 校验模块，下载固定提交的三份上游文件验证补丁应用与撤回，并用预装 Chrome 验证原生网络路径。只有完整构建工作流会在定制二进制上验证启动拒绝和实际代理流量。定制测试要求三类异常配置均返回上游不支持参数的退出码 13，再执行八项网络测试。

## Windows 优先

- 本地快速验证需要 Node.js 24 和 OpenSSL 3。安装 Git for Windows 时通常已经附带 OpenSSL。解压后双击 Windows-test.cmd 可测试已安装的 Chrome，也可将自编译的 chrome.exe 拖到脚本上。测试只使用临时配置，不更改系统根证书。
- GitHub 标准机器可以运行 Desktop HTTPS proxy tests。在 Actions 中手动运行。默认只测 Windows，勾选 include_mac 后增加 Mac。该任务无需完整 Chromium 工作区。私有仓库可能消耗 Actions 配额。
- 完整构建流程保存在 ci/chromium.yml.example，公开仓库不会加载该模板。仅在受信任的私有仓库中将其复制为 .github/workflows/chromium.yml，再使用专用自托管机器构建。Windows 源码检出时请关闭 Git 的 core.autocrlf 以保留上游 LF 换行。环境要求见计划，另需 OpenSSL 3 可从服务账号的 PATH 调用。工作流设置 Node.js 24，调用 chromium/overlay.py 在固定版本上应用补丁、编译并撤回补丁。构建进程被强制终止时请检查工作区。仅在定制版测试通过后上传安装包或应用包。未验证安装器本身、签名或自动升级。

## 测试边界

测试只向本机临时端口发起测试页请求。直连对照证明目标可直接访问。其余七项比较目标接受的 TCP 连接数与代理成功转发数，并校验页面标题、错误类型和浏览器退出状态。代理仅接受指定的测试域名和随机端口。正向用例只对本次生成的测试公钥设置证书例外。证书失败用例分别去除一侧例外。没有验证正式 CA、证书过期、系统凭据保存、DNS 或 WebRTC。断线用例分别在代理握手前关闭 TCP、在目标站收到 HTTPS 请求后重置 CONNECT 流。认证成功用例仅向本机测试代理提交随机凭据，并检查目标站没有收到认证头。

tests/results-linux.jsonl 记录早期六项测试在本机 Chromium 156 下两轮运行。accepted 是目标站接受的 TCP 数，forwarded 是代理成功连接目标的次数，hits 是目标收到的 HTTP 请求，attempts 包括浏览器后台连接尝试。结果不代表 Windows 或 macOS 已通过。
