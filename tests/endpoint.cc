#include "../chromium/required_https_proxy.h"
#include <iostream>
#include <string>

int main() {
  using required_https_proxy::IsValidEndpoint;
  for (auto good : {"https://proxy.example:443", "https://Proxy-1:1",
                    "https://127.0.0.1:65535", "https://xn--abc.test:8443"}) {
    if (!IsValidEndpoint(good)) return 1;
  }
  for (auto bad : {"", "http://host:80", "https://host", "https://host:0",
                   "https://host:65536", "https://host:0443", "https://host:+1",
                   "https://host:443/", "https://user:pass@host:443",
                   "https://user@host:443", "https://host:443,direct://",
                   "https://host:443;https=direct://", "https://host:443\n",
                   "https://127.1:443", "https://0177.0.0.1:443",
                   "https://0x7f000001:443", "https://256.0.0.1:443",
                   "https://proxy..example:443", "https://-host:443",
                   "https://proxy.test.:443", "https://[::1]:443"}) {
    if (IsValidEndpoint(bad)) return 2;
  }
  if (IsValidEndpoint("https://" + std::string(64,'a') + ":1")) return 3;
  std::cout << "Endpoint validation passed\n";
}
