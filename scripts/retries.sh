# Trying a download or a GitHub call again when it failed on the network, for the Nix cache scripts, which source this file.
#
# RETRY_TRIES is how many tries there are. RETRY_PAUSE is the first pause between them, in seconds; each later one is that
# much longer than the one before.
retry_tries=${RETRY_TRIES:-3}
retry_pause=${RETRY_PAUSE:-20}

# What Nix, curl and gh say when the network or the other side failed them.
network_failure="error: unable to download|no substituter that can (build|provide) it|error: some substitutes for the outputs|curl: [(](6|7|16|18|28|35|52|55|56|92)[)]|dial tcp|i/o timeout|TLS handshake timeout|connection reset by peer|unexpected EOF|error connecting to|HTTP (429|5[0-9][0-9])"
# What Nix says when a builder ran and failed.
build_failure="error: builder |Reason: builder |failed with exit code|error: hash mismatch"

# Whether the output in file $1 shows a network failure and no failed build. What builders print comes after "name> ".
failed_on_network() {
  local lines
  lines=$(grep -vE '^ *[^ ]*> ' "$1")
  ! grep -qE "$build_failure" <<< "$lines" && grep -qE "$network_failure" <<< "$lines"
}

pause_after_try() {
  echo "Try $1 of $retry_tries failed on the network; trying again in $((retry_pause * $1)) seconds."
  sleep $((retry_pause * $1))
}

# Runs a command, again when the network or `timeout` (124) ended it, and leaves its output in $answer and its errors in the file $log.
with_retries() {
  local try status
  log=${log:-$(mktemp)}
  for ((try = 1; ; try++)); do
    status=0
    answer=$("$@" 2> "$log") || status=$?
    if [ "$status" -eq 0 ] || [ "$try" -ge "$retry_tries" ]; then return "$status"; fi
    [ "$status" -eq 124 ] || failed_on_network "$log" || return "$status"
    grep -E "$network_failure" "$log" | sort -u | head -n 5
    pause_after_try "$try"
  done
}
