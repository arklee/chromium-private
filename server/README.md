# Desktop Proxy 服务端

Linux x86-64，Caddy 2 内置 desktop_proxy 模块。使用专用域名、合法证书、HTTP/2 或 HTTP/1.1，支持 CONNECT 至公网 443 和普通 HTTP 至公网 80。客户端到代理经过 TLS。普通 HTTP 在离开代理后仍是明文。

## 初次部署

使用独立的 Debian 或 Ubuntu 主机，需有 systemd、可写的持久化存储及公网 DNS。将实际域名的 A 记录和可用的 AAAA 记录指向该机，允许入站 TCP 80、443 和出站 DNS、HTTP、HTTPS。确认 80 和 443 没有其他服务占用。仅在自己管理的主机使用，先检查安装脚本。解压发行包内的 tar.gz 后执行

    sudo bash install.sh proxy.example.com
    sudo desktop-proxy account /etc/desktop-proxy/accounts add alice 32 90

替换示例域名。安装脚本创建低权限系统用户并启用服务，保留已有配置。Caddy 自动申请并续签证书。首次签发可能需要等待，请用 journalctl -u desktop-proxy 查看状态。验证证书就绪后，在客户端填写 https://实际域名:443。第二条命令只显示一次随机密码，请通过私密渠道交给使用者，勿提交至仓库或工单。新用户默认上限 32 个并发请求或隧道，省略天数则长期有效。示例为 90 天。

## 同域名网站与升级

直接访问 `https://你的域名/` 可打开静态首页。将自己的公开网页放入 `/srv/desktop-proxy/site/`，替换 `index.html` 即可，无需重启。目录和文件应允许服务用户读取。不要放入密钥、账号、备份或指向其他目录的符号链接。此目录的文件可能被任何人下载。

Caddy 将本站域名的非 CONNECT 请求交给静态网站，缺少的页面返回 404。CONNECT 和其他主机的转发请求仍需代理认证，未认证时返回 407 以触发 Chromium 登录框。对外提供网页不等于防主动探测，代理协议和流量特征没有改变。

升级时把新版发行包解压到新目录，使用原域名重新执行安装命令。服务会重启，现有连接会中断。原版默认配置在同域名下自动备份到 `/etc/desktop-proxy/gateway.json.before-site` 后升级。自定义配置保留，需手动合并新版 gateway.json 中位于 desktop_proxy 前的静态路由，替换示例域名后重启服务。已有账号、密码和首页保留。升级后用未启用代理的浏览器检查首页，再在定制 Chromium 中验证代理访问。

## 反向代理本机网站

可选工具需要 Python 3。在发行包目录执行，确保目标域名都已解析到此服务器。假设主域名为 web.example.com，本机两个公开网站分别通过 HTTP 监听 127.0.0.1 的 8080、9000 端口。

    sudo python3 sites.py web.example.com=8080 blog.example.com=9000

主域名也可以用作定制 Chromium 的 HTTPS 代理地址。网站访客直接访问后端提供的网页，网站的用户登录由网站自行处理。请勿把数据库、内部管理工具等私有服务作为公开网站。域名不要启用 CDN 转发。后端仅需监听回环地址。

每次执行都要列出完整映射。端口范围为 1024 到 65535。若不指定主域名的映射，主域名保留静态首页。执行 `sudo python3 sites.py --static` 可以恢复单个静态站点。切换配置会重启服务并断开已有连接，账号不变。旧配置备份在 /etc/desktop-proxy/gateway.before-sites。工具拒绝覆盖手工定制的配置，可先用 `python3 sites.py --print web.example.com web.example.com=8080` 查看示例再自行合并。

## 本机管理

以下操作在服务器执行，管理文件不对网络开放。请逐项使用，不要并发修改同一个账号。

    sudo desktop-proxy account /etc/desktop-proxy/accounts list
    sudo desktop-proxy account /etc/desktop-proxy/accounts rotate alice
    sudo desktop-proxy account /etc/desktop-proxy/accounts disable alice
    sudo desktop-proxy account /etc/desktop-proxy/accounts enable alice
    sudo desktop-proxy account /etc/desktop-proxy/accounts delete alice
    sudo cat /var/lib/desktop-proxy/traffic.json

新连接读取当前账号文件。已建立的会话约每 5 秒检查到期、禁用、删除及密码轮换。密码由 32 个随机字节生成，只存 SHA-256 摘要，不支持低熵自选密码。统计是每用户的上下行负载字节及活动数快照，按名称累计，重启和异常退出可能丢失最近变化，不用于计费。配置文件更新后需重启服务，账号变化无需重启。

## 使用边界

不配置访问日志，系统错误或证书日志仍可能含主机信息。禁止回环、常见保留地址、私网、链路本地、主机网卡和元数据地址。解析后按校验过的 IP 拨号。应在主机出口防火墙额外禁止内部网段、管理端点及本机公网 NAT 地址。未提供 UDP、任意端口或浏览器外全局代理。不启用调试日志，不要把测试证书例外带入实际使用。

停止服务可使用 sudo systemctl disable --now desktop-proxy。该命令保留证书、账号、日志和配置。
