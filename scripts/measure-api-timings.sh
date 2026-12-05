#!/usr/bin/env bash
# R1-11 / R1-21 API timings on a disposable database: migrate, seed, load the seed SQL, start the API, time it.
set -Eeuo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
here="$repo/scripts"
project="persofi-timings-$$"
compose=(docker compose --project-name "$project" --file "$repo/compose.test.yaml")
export PERSOFI_TEST_DATABASE_PASSWORD PERSOFI_TEST_ROOT_PASSWORD
PERSOFI_TEST_DATABASE_PASSWORD=$(openssl rand -hex 24)
PERSOFI_TEST_ROOT_PASSWORD=$(openssl rand -hex 24)
trap '"${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true' EXIT

"${compose[@]}" build --quiet tests
"${compose[@]}" up -d --wait database
"${compose[@]}" run --rm --no-deps tests sh -c "npx prisma migrate deploy >/dev/null && node dist/prisma/seed.js >/dev/null"

# The seed SQL expects accounts 1-3 (Debit, Credit, and a non-credit account it transfers to).
mysql_root=("${compose[@]}" exec -T database sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" persofi_test 2>/dev/null')
echo "INSERT INTO Account (id, name, accountType, currency, active) VALUES
  (1,'Debit','Debit','CAD',1),(2,'Credit','Credit','CAD',1),(3,'Pocket Money','Cash','CAD',1);" | "${mysql_root[@]}"
"${mysql_root[@]}" < "$repo/app/prisma/seed_transactions_with_inits.sql"

"${compose[@]}" run --rm --no-deps -e NODE_ENV=dev -e PORT=5000 -v "$here:/scripts:ro" tests sh -c '
  node dist/src/index.js >/tmp/api.log 2>&1 &
  for i in $(seq 1 50); do wget -qO- http://127.0.0.1:5000/api/ >/dev/null 2>&1 && break; sleep 0.2; done
  node /scripts/measure-api-timings.js'
