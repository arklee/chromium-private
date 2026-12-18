#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
domain="${1:?Supply the public DNS name for automatic TLS}"
[[ "$domain" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || exit 2
[[ $EUID == 0 ]] || { echo "Run as root"; exit 2; }
id desktop-proxy &>/dev/null || useradd --system --home-dir /var/lib/desktop-proxy --shell /usr/sbin/nologin desktop-proxy
install -m 755 desktop-proxy /usr/local/bin/desktop-proxy
install -d -o root -g desktop-proxy -m 0750 /etc/desktop-proxy
install -d -o root -g desktop-proxy -m 2750 /etc/desktop-proxy/accounts
install -d -o desktop-proxy -g desktop-proxy -m 0700 /var/lib/desktop-proxy
if [[ ! -e /etc/desktop-proxy/gateway.json ]]; then
  sed "s/proxy.example.com/$domain/" gateway.json > /etc/desktop-proxy/gateway.json
else
  echo 'Existing gateway.json preserved. Check the certificate hostname.'
fi
install -m 644 desktop-proxy.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable desktop-proxy
systemctl restart desktop-proxy
systemctl is-active desktop-proxy
