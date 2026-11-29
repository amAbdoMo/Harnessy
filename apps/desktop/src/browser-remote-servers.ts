/** Discovery command and response for explicitly selected SSH development hosts. */

/** Fixed POSIX command for Linux and macOS. Probe only loopback endpoints reported as listening. */
export const REMOTE_BROWSER_SERVERS_COMMAND = String.raw`
command -v curl >/dev/null 2>&1 || exit 65
if command -v ss >/dev/null 2>&1; then
  listeners=$(ss -H -ltn) || exit 1
  addresses=$(printf '%s\n' "$listeners" | awk '$1 == "LISTEN" { print $4 }')
elif command -v lsof >/dev/null 2>&1; then
  addresses=$(lsof -nP -iTCP -sTCP:LISTEN -Fn | sed -n 's/^n//p')
else
  exit 65
fi
printf '%s\n' "$addresses" | awk '
  match($0, /:[0-9]+$/) {
    host = substr($0, 1, RSTART - 1)
    port = substr($0, RSTART + 1) + 0
    if (port < 1 || port > 65535) next
    if (host == "0.0.0.0") host = "127.0.0.1"
    if (host == "[::]" || host == "::") host = "[::1]"
    if (host == "*") host = "localhost"
    if (host != "127.0.0.1" && host != "[::1]" && host != "localhost") next
    url = "http://" host ":" port "/"
    if (!seen[url]++ && ++count <= 24) print url
  }
' | {
  while IFS= read -r url; do
    (
      status=$(curl -q --noproxy '*' --head --silent --output /dev/null --write-out '%{http_code}' --max-time 2 --url "$url") || exit
      case "$status" in [1-5][0-9][0-9]) printf 'HARNESSY_HTTP %s\n' "$url";; esac
    ) &
  done
  wait
}
`.trim()

/**
 * Accept only marked loopback HTTP addresses from the fixed discovery command.
 * @param output - bounded SSH stdout, which may include login text.
 * @returns up to twelve unique, port-ordered browser addresses.
 */
export function discoveredRemoteBrowserServers(output: string): readonly string[] {
  const addresses = new Map<string, number>()
  for (const line of output.split(/\r?\n/u)) {
    const [, url, port] = /^HARNESSY_HTTP (http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})\/)$/u.exec(line) ?? []
    if (url === undefined || Number(port) > 65535) continue
    addresses.set(new URL(url).href, Number(port))
  }
  return [...addresses].sort(([a, aPort], [b, bPort]) => aPort - bPort || a.localeCompare(b)).slice(0, 12).map(([url]) => url)
}
