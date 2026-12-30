"""Generate Caddy routes for trusted HTTP services on the same Linux host."""
import copy
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

CONFIG = Path('/etc/desktop-proxy/gateway.json')
TEMPLATE = Path(__file__).with_name('gateway.json')


def hostname(value):
    value = value.lower()
    if (len(value) > 253 or '.' not in value or not re.fullmatch('[a-z]{2,}', value.split('.')[-1])
            or any(not re.fullmatch('[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', part)
                   for part in value.split('.'))):
        raise ValueError(f'Invalid DNS name: {value}')
    return value


def render(primary, mappings):
    primary = hostname(primary)
    config = json.loads(TEMPLATE.read_text().replace('proxy.example.com', primary))
    server = config['apps']['http']['servers']['gateway']
    site, proxy = server['routes']
    hosts = {}
    for item in mappings:
        name, _, port = item.partition('=')
        name = hostname(name)
        if name in hosts or not re.fullmatch('[0-9]{1,5}', port) or not 1024 <= int(port) <= 65535:
            raise ValueError(f'Expected unique domain=port with port 1024..65535: {item}')
        hosts[name] = int(port)
    routes = [] if primary in hosts else [site]
    for name, port in hosts.items():
        route = copy.deepcopy(site)
        route['match'][0]['host'] = [name]
        route['handle'][-1] = {
            'handler': 'reverse_proxy',
            'upstreams': [{'dial': f'127.0.0.1:{port}'}],
            'headers': {'request': {'delete': ['Proxy-Authorization', 'Proxy-Connection']}},
        }
        routes.append(route)
    server['routes'] = routes + [proxy]
    config['apps']['tls']['certificates']['automate'] = [primary] + [h for h in hosts if h != primary]
    return config


def apply(mappings):
    if os.geteuid() != 0:
        sys.exit('Run as root')
    current = json.loads(CONFIG.read_text())
    primary = current['apps']['tls']['certificates']['automate'][0]
    new = render(primary, mappings)
    if current == new:
        print('Already configured')
        return
    # Only replace stock settings or the exact last output from this tool.
    previous = CONFIG.with_suffix('.managed')
    if current != render(primary, []) and (not previous.exists() or current != json.loads(previous.read_text())):
        sys.exit('Custom configuration detected. Use --print and merge manually.')
    restart = ['systemctl', 'restart', 'desktop-proxy']
    with tempfile.TemporaryDirectory(dir=CONFIG.parent) as directory:
        tmp = Path(directory) / 'gateway.json'
        tmp.write_text(json.dumps(new, indent=2) + '\n')
        os.chown(tmp, 0, CONFIG.stat().st_gid)
        tmp.chmod(0o640)
        backup = CONFIG.with_suffix('.before-sites')
        shutil.copy2(CONFIG, backup)
        os.chown(backup, 0, CONFIG.stat().st_gid)
        os.replace(tmp, CONFIG)
        try:
            subprocess.run(restart, check=True)
            subprocess.run(['systemctl', 'is-active', '--quiet', 'desktop-proxy'], check=True)
        except subprocess.CalledProcessError:
            os.replace(backup, CONFIG)
            subprocess.run(restart, check=True)
            raise
        shutil.copyfile(CONFIG, previous)
        print('Applied. Previous config:', backup)


if __name__ == '__main__':
    args = sys.argv[1:]
    if args[:1] == ['--print'] and len(args) >= 2:
        print(json.dumps(render(args[1], args[2:]), indent=2))
    elif args and not args[0].startswith('--'):
        apply(args)
    elif args == ['--static']:
        apply([])
    else:
        sys.exit('sites.py domain=port [domain=port ...] | --static | --print primary [domain=port ...]')
