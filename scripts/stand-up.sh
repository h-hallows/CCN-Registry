#!/usr/bin/env bash
# Apply the schema to the deployment's database and mint a sign-in link.
#
# Everything this needs comes from the environment, because the scripts underneath
# deliberately do not read .env — a migration that silently runs against the wrong
# database is the failure scripts/core-script.mjs is built to prevent. Export the three
# below in this shell, then run this once.
#
#   export DATABASE_URL='postgresql://...pooler...:6543/postgres?sslmode=require'
#   export DIRECT_URL='postgresql://...:5432/postgres?sslmode=require'
#   export OPERATOR_EMAILS='you@example.com'
#   ./scripts/stand-up.sh
#
# Nothing here prints a connection string.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { printf '\n  %s\n\n' "$1" >&2; exit 1; }

# Vercel's Supabase integration injects POSTGRES_URL and POSTGRES_URL_NON_POOLING, which
# are two of the five names both applications already read. Paste that snippet into
# .env.supabase (gitignored) and this maps them onto the two names the migration wants,
# so nobody has to work out which of the seven Supabase gives you is the unpooled one.
if [ -f .env.supabase ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env.supabase
  set +a
fi
: "${DATABASE_URL:=${POSTGRES_URL:-}}"
: "${DIRECT_URL:=${POSTGRES_URL_NON_POOLING:-}}"
export DATABASE_URL DIRECT_URL

[ -n "${DATABASE_URL:-}" ] || fail 'DATABASE_URL is not set. Without it the migration would run against the embedded PGlite directory instead of your database, and say it succeeded.'
[ -n "${DIRECT_URL:-}"   ] || fail 'DIRECT_URL is not set. Migration 0001 has CREATE TYPE, CREATE FUNCTION and CREATE TRIGGER in it, and a transaction pooler cannot execute those.'
[ -n "${OPERATOR_EMAILS:-}" ] || fail 'OPERATOR_EMAILS is not set. The login form checks the address against it before anything else, so a link minted for an address it does not list fails at the last step for no visible reason.'

case "$DIRECT_URL" in
  *:6543*) fail 'DIRECT_URL points at port 6543, which is the transaction pooler. Migrations need the direct connection, usually 5432.' ;;
esac

email="${1:-${OPERATOR_EMAILS%%,*}}"
console="${2:-https://ccn-registry.vercel.app}"

printf '\n== 1/2  applying the schema ==\n\n'
npm run db:deploy

printf '\n== 2/2  minting a sign-in link for %s ==\n\n' "$email"
npm run operator:link -- "$email" "$console"
