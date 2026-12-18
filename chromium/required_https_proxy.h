#ifndef CHROME_APP_REQUIRED_HTTPS_PROXY_H_
#define CHROME_APP_REQUIRED_HTTPS_PROXY_H_

#include <charconv>
#include <string_view>
#include <system_error>

namespace required_https_proxy {

// Accept only a single unambiguous HTTPS authority. Do not interpret a URL
// as a Chromium proxy rule list, normalize userinfo or accept an implicit port.
inline bool IsValidEndpoint(std::string_view endpoint) {
  constexpr std::string_view prefix = "https://";
  if (!endpoint.starts_with(prefix)) {
    return false;
  }
  endpoint.remove_prefix(prefix.size());
  const auto colon = endpoint.find(':');
  if (colon == std::string_view::npos || colon == 0 || colon > 253) {
    return false;
  }
  auto host = endpoint.substr(0, colon);
  auto port = endpoint.substr(colon + 1);
  if (port.empty() || port.size() > 5 || port.front() == '0') {
    return false;
  }
  unsigned value = 0;
  const auto result = std::from_chars(port.data(), port.data() + port.size(), value);
  if (result.ec != std::errc() || result.ptr != port.data() + port.size() ||
      value == 0 || value > 65535) {
    return false;
  }

  // Disallow shorthand, octal and hexadecimal IPv4 forms.
  int labels = 0;
  bool dotted_ipv4 = true;
  while (true) {
    const auto dot = host.find('.');
    const auto label = host.substr(0, dot);
    if (label.empty() || label.size() > 63 || label.front() == '-' ||
        label.back() == '-' ||
        label.find_first_not_of("abcdefghijklmnopqrstuvwxyz"
                                "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-") !=
            std::string_view::npos) {
      return false;
    }
    ++labels;
    const bool numeric = label.find_first_not_of("0123456789") ==
                         std::string_view::npos;
    if (!numeric || label.size() > 3 ||
        (label.size() > 1 && label.front() == '0') ||
        (label.size() == 3 && label > "255")) {
      dotted_ipv4 = false;
    }
    if (dot == std::string_view::npos) {
      if (numeric) {
        return dotted_ipv4 && labels == 4;
      }
      return !((label.starts_with("0x") || label.starts_with("0X")) &&
               label.substr(2).find_first_not_of("abcdefABCDEF0123456789") ==
                   std::string_view::npos);
    }
    host.remove_prefix(dot + 1);
  }
}

}  // namespace required_https_proxy

#endif  // CHROME_APP_REQUIRED_HTTPS_PROXY_H_
