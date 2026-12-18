# 桌面 Chromium 代理测试包

本包用于验证原生 HTTPS 代理和构建流程。当前没有修改 Chromium 的协议实现，没有浏览器安装包。

## Windows 优先

- 本地快速验证需要 Node.js 24 和 OpenSSL 3。安装 Git for Windows 时通常已经附带 OpenSSL。解压后双击 Windows-test.cmd 可测试已安装的 Chrome，也可将自编译的 chrome.exe 拖到脚本上。测试只使用临时配置，不更改系统根证书。
- GitHub 标准机器可以运行 Desktop HTTPS proxy tests。在 Actions 中手动运行。默认只测 Windows，勾选 include_mac 后增加 Mac。该任务验证预装浏览器，不下载 Chromium 源码。私有仓库可能消耗 Actions 配额。
- 完整构建流程保存在 ci/chromium.yml.example，公开仓库不会加载该模板。仅在受信任的私有仓库中将其复制为 .github/workflows/chromium.yml，再使用专用自托管机器构建。环境要求见计划，另需 OpenSSL 3 可从服务账号的 PATH 调用。工作流设置 Node.js 24，在新编译的浏览器通过八项检查后才上传安装包或应用包。未验证安装器本身、签名或自动升级。

## 测试边界

测试只向本机临时端口发起测试页请求。直连对照证明目标可直接访问。其余七项比较目标接受的 TCP 连接数与代理成功转发数，并校验页面标题、错误类型和浏览器退出状态。代理仅接受指定的测试域名和随机端口。正向用例只对本次生成的测试公钥设置证书例外。证书失败用例分别去除一侧例外。没有验证正式 CA、证书过期、系统凭据保存、DNS 或 WebRTC。断线用例分别在代理握手前关闭 TCP、在目标站收到 HTTPS 请求后重置 CONNECT 流。认证成功用例仅向本机测试代理提交随机凭据，并检查目标站没有收到认证头。

tests/results-linux.jsonl 记录早期六项测试在本机 Chromium 156 下两轮运行。accepted 是目标站接受的 TCP 数，forwarded 是代理成功连接目标的次数，hits 是目标收到的 HTTP 请求，attempts 包括浏览器后台连接尝试。结果不代表 Windows 或 macOS 已通过。
