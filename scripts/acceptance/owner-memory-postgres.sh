#!/usr/bin/env bash
# Opt-in local/CI fixture. Never takes a connection string from the environment.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
suffix=$(openssl rand -hex 6)
database="owner_memory_${suffix}"
role="memory_fixture_${suffix}"
password=$(openssl rand -hex 24)
admin_password=$(openssl rand -hex 24)
container=$(POSTGRES_PASSWORD="$admin_password" docker run -d -e POSTGRES_PASSWORD -p 127.0.0.1::5432 pgvector/pgvector:1.0.0-pg17)
trap 'docker rm -fv "$container" >/dev/null' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for ((i=0; i<60; i++)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
  sleep 1
done
binding=$(docker port "$container" 5432/tcp)
[[ "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]] || exit 1
port="${BASH_REMATCH[1]}"
admin() { docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
admin -d postgres -v db="$database" -v role="$role" -v pw="$password" <<'SQL'
CREATE ROLE :"role" LOGIN PASSWORD :'pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE :"db";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"role";
SQL
printf "CREATE EXTENSION vector;\n" | admin -d "$database"
node --input-type=module -e 'import {ownerMemorySchema} from "./src/owner-memory/pg.mts";console.log(ownerMemorySchema)' | admin -d "$database"
admin -d "$database" -v role="$role" <<'SQL'
GRANT USAGE ON SCHEMA public TO :"role";
GRANT SELECT,INSERT,UPDATE ON TABLE public.owner_memory_records,public.owner_memory_revisions TO :"role";
SQL
# The fresh conversation uses the normal Workspace host and its compiled browser assets.
node scripts/build.mjs
# A test-only URL for the disposable database; this is not a platform DSN.
env -i PATH="$PATH" LANG=C OPEN_ETF_OWNER_MEMORY_TEST_PG_URL="postgresql://$role:$password@127.0.0.1:$port/$database" \
  node --test --test-reporter=spec test/owner-memory-postgres.test.mjs test/owner-memory-import-postgres.test.mjs

# Exercise the packaged account migration on a separate runtime database.
account_db="account_${suffix}"
admin -d postgres -v db="$account_db" -v role="$role" <<'SQL'
CREATE DATABASE :"db";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"role";
SQL
plan=$(node scripts/postgres-assets.mjs account-memory-qualification)
while IFS= read -r migration; do
  admin -d "$account_db" -v runtime_role="$role" < "dist/scripts/deploy/$migration"
done <<< "$plan"
env -i PATH="$PATH" LANG=C OPEN_ETF_TEST_ACCOUNT_MEMORY=1 \
  OPEN_ETF_TEST_POSTGRES_URL="postgresql://$role:$password@127.0.0.1:$port/$account_db" \
  node --test --test-name-pattern='account memory (uses the pinned workspace|captures explicit self-report)' test/postgres-runtime-owner-timeline.test.mjs

# Additional schema-only observation on a third empty, disposable database.
# This uses only the published SQL and a synthetic, unprivileged fixture role.
# No expected fingerprint, environment credential, or deployment input is needed.
shape_db="schema_probe_${suffix}"
server_number=$(admin -At -d postgres -c 'SHOW server_version_num;')
dump_version=$(docker exec "$container" pg_dump --version)
[[ "$server_number" == 170012 && "$dump_version" == 'pg_dump (PostgreSQL) 17.12'* ]]
admin -d postgres -v db="$shape_db" <<'SQL'
CREATE ROLE project_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE :"db";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO project_runtime;
SQL
admin -d "$shape_db" -c 'REVOKE ALL ON SCHEMA public FROM PUBLIC;'

shape_apply() {
  local name="$1"
  admin -d "$shape_db" -v runtime_role=project_runtime < "dist/scripts/deploy/postgres-$name.sql" >/dev/null
}
shape_fingerprint() {
  local phase="$1" hash
  hash=$(docker exec "$container" pg_dump -w -U postgres -d "$shape_db" \
      --schema-only --schema=open_etf_runtime |
    python3 -c 'import hashlib,sys; print(hashlib.sha256(b"".join(line for line in sys.stdin.buffer.read().splitlines(keepends=True) if not line.startswith((b"--",b"\\restrict ",b"\\unrestrict ")))).hexdigest())')
  [[ "$hash" =~ ^[0-9a-f]{64}$ ]]
  printf 'SYNTHETIC_SCHEMA_FINGERPRINT %s %s\n' "$phase" "$hash"
}

# The original published assets establish the initial schema before testing
# the two additive Watch changes. No optional schema objects are inferred.
for migration in runtime daily-watch answer-feedback request-usage research-delivery research-follow-ups household; do
  cmp "scripts/deploy/postgres-$migration.sql" "dist/scripts/deploy/postgres-$migration.sql"
  shape_apply "$migration"
done
cmp <(node scripts/deploy/postgres-owner-memory.mjs) dist/scripts/deploy/postgres-owner-memory.sql
shape_apply owner-memory
vector_version=$(admin -At -d "$shape_db" -c "SELECT extversion FROM pg_extension WHERE extname='vector';")
[[ "$vector_version" == '1.0.0' ]]
printf 'SYNTHETIC_SCHEMA_VERSIONS postgres_num=%s pg_dump=%s vector=%s\n' "$server_number" "$dump_version" "$vector_version"
shape_fingerprint before
for migration in daily-watch-archive daily-watch-prompt; do
  cmp "scripts/deploy/postgres-$migration.sql" "dist/scripts/deploy/postgres-$migration.sql"
  sha256sum "dist/scripts/deploy/postgres-$migration.sql"
  shape_apply "$migration"
  shape_fingerprint "after-$migration"
done
