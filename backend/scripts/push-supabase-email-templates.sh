#!/usr/bin/env bash
# Uploads the auth email templates in emails/supabase/ to the Supabase
# project, so confirm sign-up, sign-in link, password reset… share the base
# the welcome email uses. The files are generated from src/email.rs:
#
#   UPDATE_EMAILS=1 cargo test email      # regenerate after changing them
#
# Usage:
#   SUPABASE_ACCESS_TOKEN=sbp_… SUPABASE_PROJECT_REF=abcdefgh… \
#     scripts/push-supabase-email-templates.sh [--dry-run]
#
# The token is a personal access token (supabase.com/dashboard/account/tokens).
# This changes the live project: what it sends goes to real users.
set -euo pipefail

dry_run=false
case "$#:${1:-}" in
  0:) ;;
  1:--dry-run) dry_run=true ;;
  *) echo "usage: $0 [--dry-run]" >&2; exit 2 ;;
esac

cd "$(dirname "$0")/.."
dir=emails/supabase
: "${SUPABASE_ACCESS_TOKEN:?set SUPABASE_ACCESS_TOKEN}"
: "${SUPABASE_PROJECT_REF:?set SUPABASE_PROJECT_REF}"
command -v jq >/dev/null || { echo "needs jq"; exit 1; }

# Check every file up front: a failed read inside the $(...) below wouldn't
# stop the script, and a partial upload would mix old and new templates.
keys=$(jq -r 'keys[]' "$dir/subjects.json")
for key in $keys; do
  [[ -r "$dir/$key.html" ]] || { echo "missing $dir/$key.html" >&2; exit 1; }
done

# One object with mailer_subjects_<key> and mailer_templates_<key>_content
# for every template, the field names Supabase's auth config uses.
body=$(
  for key in $keys; do
    jq -n \
      --arg key "$key" \
      --arg subject "$(jq -r --arg k "$key" '.[$k]' "$dir/subjects.json")" \
      --rawfile html "$dir/$key.html" \
      '{("mailer_subjects_" + $key): $subject, ("mailer_templates_" + $key + "_content"): $html}'
  done | jq -s 'add'
)

expected=$(( $(echo "$keys" | wc -w) * 2 ))
actual=$(echo "$body" | jq 'length')
if [[ "$actual" != "$expected" ]]; then
  echo "built $actual fields, expected $expected; not uploading" >&2
  exit 1
fi

if $dry_run; then
  echo "$body" | jq 'with_entries(.value |= (if (.|length) > 80 then .[0:80] + "…" else . end))'
  exit 0
fi

curl -fsS -X PATCH "https://api.supabase.com/v1/projects/$SUPABASE_PROJECT_REF/config/auth" \
  -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  --data "$body" | jq 'with_entries(select(.key | startswith("mailer_subjects")))'
