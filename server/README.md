# Desktop Proxy 服务端

Linux x86-64，Caddy 2 内置 desktop_proxy 模块。使用专用域名、合法证书、HTTP/2 或 HTTP/1.1，支持 CONNECT 至公网 443 和普通 HTTP 至公网 80。客户端到代理经过 TLS。普通 HTTP 在离开代理后仍是明文。

## 初次部署

使用独立的 Debian 或 Ubuntu 主机，需有 systemd、可写的持久化存储及公网 DNS。将实际域名的 A 记录和可用的 AAAA 记录指向该机，允许入站 TCP 80、443 和出站 DNS、HTTP、HTTPS。确认 80 和 443 没有其他服务占用。仅在自己管理的主机使用，先检查安装脚本。解压发行包内的 tar.gz 后执行

    sudo bash install.sh proxy.example.com
    sudo desktop-proxy account /etc/desktop-proxy/accounts add alice 32 90

替换示例域名。安装脚本创建低权限系统用户并启用服务，保留已有配置。Caddy 自动申请并续签证书。首次签发可能需要等待，请用 journalctl -u desktop-proxy 查看状态。验证证书就绪后，在客户端填写 https://实际域名:443。第二条命令只显示一次随机密码，请通过私密渠道交给使用者，勿提交至仓库或工单。新用户默认上限 32 个并发请求或隧道，省略天数则长期有效。示例为 90 天。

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
