#!/usr/bin/env bash
set -euo pipefail

REMOTE_URL="${OPENCLAW_REF_REMOTE:-https://github.com/openclaw/openclaw.git}"
REF=""
EXPECTED_SHA=""
FALLBACK_OK=0
GITHUB_OUTPUT_FILE="${GITHUB_OUTPUT:-}"

usage() {
  cat >&2 <<'EOF'
Usage: resolve-openclaw-ref.sh --ref <ref> [--expected-sha <sha>] [--fallback-ok] [--github-output <file>]

Fast-resolves OpenClaw branch and tag refs with git ls-remote. Full commit SHAs
are returned as fallback refs so callers can decide whether to run deeper
reachability validation.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref)
      REF="${2:-}"
      shift 2
      ;;
    --expected-sha)
      EXPECTED_SHA="${2:-}"
      shift 2
      ;;
    --fallback-ok)
      FALLBACK_OK=1
      shift
      ;;
    --github-output)
      GITHUB_OUTPUT_FILE="${2:-}"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 2
      ;;
  esac
done

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

lowercase() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

write_output() {
  local key="$1"
  local value="$2"
  if [[ -n "$GITHUB_OUTPUT_FILE" ]]; then
    printf '%s=%s\n' "$key" "$value" >> "$GITHUB_OUTPUT_FILE"
  else
    printf '%s=%s\n' "$key" "$value"
  fi
}

resolve_unique_remote_ref() {
  local refspec
  local -a matches=()
  for refspec in "$@"; do
    [[ -n "$refspec" ]] || continue
    local raw=""
    local stderr_file=""
    local status=0
    stderr_file="$(mktemp)"
    set +e
    raw="$(git ls-remote "$REMOTE_URL" "$refspec" 2>"$stderr_file")"
    status="$?"
    set -e
    if [[ "$status" -ne 0 ]]; then
      local stderr=""
      stderr="$(cat "$stderr_file")"
      rm -f "$stderr_file"
      if [[ "$refspec" == *"^{}" && "$stderr" == *"fatal: no tag message?"* ]]; then
        continue
      fi
      [[ -z "$stderr" ]] || printf '%s\n' "$stderr" >&2
      return 3
    fi
    rm -f "$stderr_file"
    matches=()
    while IFS= read -r match; do
      [[ -n "$match" ]] || continue
      matches+=("$match")
    done < <(printf '%s\n' "$raw" | awk 'NF {print $1}' | awk '!seen[$0]++')
    if [[ "${#matches[@]}" -eq 0 ]]; then
      continue
    fi
    if [[ "${#matches[@]}" -ne 1 ]]; then
      return 2
    fi
    printf '%s\n' "${matches[0]}"
    return 0
  done
  return 1
}

READ_REMOTE_MATCHES=()

copy_remote_matches() {
  local target="$1"
  eval "$target=()"
  if [[ "${#READ_REMOTE_MATCHES[@]}" -gt 0 ]]; then
    eval "$target=(\"\${READ_REMOTE_MATCHES[@]}\")"
  fi
}

read_remote_matches() {
  local output=""
  local status=0
  READ_REMOTE_MATCHES=()
  set +e
  output="$(resolve_unique_remote_ref "$@")"
  status="$?"
  set -e
  case "$status" in
    0)
      while IFS= read -r match; do
        [[ -n "$match" ]] || continue
        READ_REMOTE_MATCHES+=("$match")
      done <<< "$output"
      ;;
    1)
      ;;
    2)
      echo "Ref resolved to multiple remote matches." >&2
      exit 1
      ;;
    *)
      exit 1
      ;;
  esac
}

REF="$(trim "$REF")"
EXPECTED_SHA="$(trim "$EXPECTED_SHA")"
if [[ -z "$REF" ]] || [[ "$REF" == -* ]]; then
  echo "Expected a branch, tag, or full commit SHA; got: ${REF}" >&2
  exit 1
fi
if [[ -n "$EXPECTED_SHA" ]] && [[ ! "$EXPECTED_SHA" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "Expected --expected-sha to be a full commit SHA; got: ${EXPECTED_SHA}" >&2
  exit 1
fi

if [[ "$REF" =~ ^[0-9a-fA-F]{40}$ ]]; then
  ref_lower="$(lowercase "$REF")"
  expected_sha_lower="$(lowercase "$EXPECTED_SHA")"
  if [[ -n "$EXPECTED_SHA" ]] && [[ "$ref_lower" != "$expected_sha_lower" ]]; then
    echo "Ref SHA ${REF} does not match expected SHA ${EXPECTED_SHA}." >&2
    exit 1
  fi
  write_output sha "$ref_lower"
  write_output ref_kind sha
  write_output fast false
  write_output fallback true
  exit 0
fi

declare -a matches=()
if [[ "$REF" == refs/heads/* ]]; then
  read_remote_matches "$REF"
  copy_remote_matches matches
elif [[ "$REF" == refs/tags/* ]]; then
  read_remote_matches "${REF}^{}" "$REF"
  copy_remote_matches matches
elif [[ "$REF" == refs/* ]]; then
  read_remote_matches "$REF"
  copy_remote_matches matches
else
  read_remote_matches "refs/heads/${REF}"
  copy_remote_matches branch_matches
  read_remote_matches "refs/tags/${REF}^{}" "refs/tags/${REF}"
  copy_remote_matches tag_matches
  match_count=$(( ${#branch_matches[@]} + ${#tag_matches[@]} ))
  if [[ "$match_count" -eq 1 ]]; then
    if [[ "${#branch_matches[@]}" -eq 1 ]]; then
      matches=("${branch_matches[0]}")
      ref_kind=branch
    else
      matches=("${tag_matches[0]}")
      ref_kind=tag
    fi
  elif [[ "$match_count" -gt 1 ]]; then
    echo "Ref resolved ambiguously as both branch and tag: ${REF}" >&2
    exit 1
  fi
fi

if [[ "${#matches[@]}" -eq 1 ]]; then
  resolved="$(lowercase "${matches[0]}")"
  expected_sha_lower="$(lowercase "$EXPECTED_SHA")"
  if [[ -n "$EXPECTED_SHA" ]] && [[ "$resolved" != "$expected_sha_lower" ]]; then
    echo "Ref ${REF} resolved to ${resolved}, expected ${EXPECTED_SHA}." >&2
    exit 1
  fi
  if [[ -z "${ref_kind:-}" ]]; then
    if [[ "$REF" == refs/tags/* ]]; then
      ref_kind=tag
    elif [[ "$REF" == refs/heads/* ]]; then
      ref_kind=branch
    else
      ref_kind=ref
    fi
  fi
  write_output sha "$resolved"
  write_output ref_kind "$ref_kind"
  write_output fast true
  write_output fallback false
  exit 0
fi

if [[ "$FALLBACK_OK" -eq 1 ]]; then
  write_output sha "$EXPECTED_SHA"
  write_output ref_kind unknown
  write_output fast false
  write_output fallback true
  exit 0
fi

echo "Failed to resolve OpenClaw ref: ${REF}" >&2
exit 1
