# Desktop Proxy 启动器

需要已安装的桌面版 Google Chrome 或 Chromium，另需可用的 HTTPS 代理地址和账号。启动器不包含 Chromium，不修改系统代理，不安装根证书，不在本地监听代理端口。

1. Windows x64 解压后运行 DesktopProxy.exe。Mac Apple Silicon 解开内层 DesktopProxy.zip 后运行 DesktopProxy.app。Windows 使用系统 Windows PowerShell 和 .NET 的输入框，Mac 使用系统 osascript。发行包未购买发布证书，Mac 仅临时签名，系统安全策略可能阻止打开。请核对来源和校验值，不要关闭系统安全措施。
2. 填写 https://实际域名:443，不能包含账号、密码、路径或末尾斜杠。再次启动可修改地址。首次签发证书前请勿忽略证书警告。
3. 在新窗口打开 HTTPS 网站。仅在浏览器原生代理认证框确认代理主机无误后，输入服务端生成的账号和密码。密码保存由浏览器控制。
4. 原来的浏览器窗口不受影响。每个地址使用独立用户目录，历史记录和登录状态也分开。关闭对应的全部窗口并退出该浏览器进程后，才能确保连接结束。切换地址不会关闭旧窗口。

上次地址保存在 Windows 的 %APPDATA% 或 Mac 的 ~/Library/Application Support 下的 DesktopHTTPSProxy/endpoint.txt。该目录还包含独立的浏览器个人资料，请勿公开。命令行可用 -saved 跳过输入框，-endpoint 指定地址，-browser 指定浏览器可执行文件的完整路径。

此版本用浏览器原生固定代理参数。受企业策略、扩展、本地地址例外等影响，不能保证所有流量都经过代理。Chromium 内置设置页属于单独的源码补丁。
