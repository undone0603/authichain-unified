#!/usr/bin/env bash
#
# AuthiChain public endpoint HTTP smoke test
# Read-only GET requests; no credentials; no deployment/configuration changes.
#
# Usage:
#   bash authichain-http-smoke.sh
#   bash authichain-http-smoke.sh /path/to/evidence-parent
#
set -u
umask 077

HOST="authichain.com"
BASE="https://${HOST}"
PARENT="${1:-.}"
RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="${PARENT%/}/authichain-smoke-${RUN_ID}"

mkdir -p "$OUT" || exit 1

if ! command -v curl >/dev/null 2>&1; then
  echo "ERROR: curl is required." >&2
  exit 127
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "ERROR: openssl is required for TLS evidence." >&2
  exit 127
fi

{
  echo "AuthiChain external HTTP smoke test"
  echo "Run ID: $RUN_ID"
  echo "UTC start: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "Host: $HOST"
  echo "curl: $(curl --version | head -n 1)"
  echo "openssl: $(openssl version)"
  echo "Shell: ${BASH_VERSION:-unknown}"
  echo "OS: $(uname -a)"
  echo "Working directory: $(pwd)"
  echo "Output directory: $OUT"
  echo
} > "$OUT/run-metadata.txt"

# Record DNS answers from the local resolver.
{
  echo "DNS lookup for $HOST"
  date -u +%Y-%m-%dT%H:%M:%SZ
  if command -v getent >/dev/null 2>&1; then
    getent ahosts "$HOST" 2>&1
    echo "getent_exit=$?"
  elif command -v nslookup >/dev/null 2>&1; then
    nslookup "$HOST" 2>&1
    echo "nslookup_exit=$?"
  elif command -v dig >/dev/null 2>&1; then
    dig "$HOST" A "$HOST" AAAA 2>&1
    echo "dig_exit=$?"
  else
    echo "No getent, nslookup, or dig available."
  fi
} > "$OUT/dns.txt" 2>&1

# Record TLS handshake/certificate evidence independently of HTTP.
{
  echo "TLS probe: $HOST:443"
  echo "UTC start: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  timeout 20 openssl s_client \
    -connect "${HOST}:443" \
    -servername "$HOST" \
    -showcerts \
    -verify_return_error \
    </dev/null 2>&1
  echo "openssl_exit=$?"
  echo "UTC end: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
} > "$OUT/tls.txt" 2>&1

test_endpoint() {
  local name="$1"
  local path="$2"
  local url="${BASE}${path}"
  local dir="$OUT/$name"

  mkdir -p "$dir"

  {
    echo "Endpoint: $url"
    echo "UTC start: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "Method: GET"
    echo "Redirects: disabled"
    echo "Credentials: none"
  } > "$dir/request.txt"

  # --dump-header preserves response headers.
  # --output preserves the exact response body.
  # --write-out records status, peer IP, TLS verification, timings, etc.
  # --max-time prevents a hung request.
  curl \
    --silent \
    --show-error \
    --connect-timeout 10 \
    --max-time 30 \
    --max-redirs 0 \
    --request GET \
    --header "Accept: application/json" \
    --header "User-Agent: AuthiChain-ReadOnly-SmokeTest/1.0" \
    --dump-header "$dir/response-headers.raw" \
    --output "$dir/response-body.raw" \
    --write-out \
'http_code=%{http_code}
remote_ip=%{remote_ip}
remote_port=%{remote_port}
local_ip=%{local_ip}
http_version=%{http_version}
ssl_verify_result=%{ssl_verify_result}
time_namelookup=%{time_namelookup}
time_connect=%{time_connect}
time_appconnect=%{time_appconnect}
time_starttransfer=%{time_starttransfer}
time_total=%{time_total}
size_download=%{size_download}
url_effective=%{url_effective}
redirect_url=%{redirect_url}
' \
    "$url" > "$dir/curl-metrics.txt" 2> "$dir/curl-stderr.txt"

  local curl_exit=$?

  {
    echo "curl_exit=$curl_exit"
    echo "UTC end: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  } >> "$dir/curl-metrics.txt"

  # Preserve whether files were created, including empty response bodies.
  for file in response-headers.raw response-body.raw; do
    if [[ ! -e "$dir/$file" ]]; then
      : > "$dir/$file"
    fi
  done

  echo "$name curl_exit=$curl_exit" >> "$OUT/summary.txt"
}

: > "$OUT/summary.txt"

test_endpoint "health" "/api/x402/health"
test_endpoint "catalog" "/api/x402/catalog"
test_endpoint "agent-verify" "/api/v1/agent-verify"

{
  echo
  echo "UTC finish: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "Evidence directory: $OUT"
} >> "$OUT/run-metadata.txt"

# Hash all evidence files, excluding the manifest itself.
(
  cd "$OUT" || exit 1
  find . -type f ! -name SHA256SUMS.txt -print0 |
    sort -z |
    xargs -0 sha256sum > SHA256SUMS.txt
)

echo
echo "Smoke test finished."
echo "Evidence: $OUT"
echo "Summary:"
cat "$OUT/summary.txt"
echo "Hashes: $OUT/SHA256SUMS.txt"
