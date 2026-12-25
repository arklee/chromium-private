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
site=/srv/desktop-proxy/site
install -d -m 0755 "$site"
if [[ ! -e "$site/index.html" && ! -L "$site/index.html" ]]; then
  install -m 0644 index.html "$site/index.html"
fi
config=/etc/desktop-proxy/gateway.json
write_config() {
  local tmp
  tmp=$(mktemp /etc/desktop-proxy/gateway.XXXXXXXX)
  sed "s/proxy[.]example[.]com/$domain/g" gateway.json > "$tmp"
  chown root:desktop-proxy "$tmp"
  chmod 0640 "$tmp"
  mv -f "$tmp" "$config"
}
if [[ ! -e "$config" ]]; then
  write_config
else
  # Only migrate the previous unmodified template for this exact domain.
  old=$(cat "$config")
  normalized=$(printf '%s\n' "${old//"$domain"/proxy.example.com}" | sha256sum)
  if [[ "$old" == *\""$domain"\"* && ${normalized%% *} == 41aafd21138d8809bbd43c7029c2ac0c825a499a5d004787d85d4cc375e42bd2 ]]; then
    cp -p --backup=numbered "$config" "$config.before-site"
    write_config
    echo 'Added the website route. Backup saved as gateway.json.before-site.'
  else
    echo 'Existing gateway.json preserved. Verify the hostname and website route.'
  fi
fi
install -m 644 desktop-proxy.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable desktop-proxy
systemctl restart desktop-proxy
systemctl is-active desktop-proxy
