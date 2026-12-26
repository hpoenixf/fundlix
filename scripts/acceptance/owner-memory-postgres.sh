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

# The previous released application's actual HTTP and Worker entrypoints on
# the expanded, synthetic schema. Reuse this disposable qualification container.
rollback_db="rollback_${suffix}"
admin -d postgres -v db="$rollback_db" -v role="$role" <<'SQL'
CREATE DATABASE :"db";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"role";
SQL
admin -d "$rollback_db" -c 'REVOKE ALL ON SCHEMA public FROM PUBLIC;'
(
  : "${RUNNER_TEMP:?this release archive proof uses a disposable runner directory}"
  rollback_dir=$(mktemp -d "$RUNNER_TEMP/fundlix-watch-rollback.XXXXXXXX")
  trap 'rm -rf -- "$rollback_dir"' EXIT
  previous_tar="$rollback_dir/previous.tar.gz"
  previous_root="$rollback_dir/previous"
  mkdir "$previous_root"
  curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location --max-time 75 \
    https://github.com/hpoenixf/fundlix/releases/download/v2.2.2/fundlix-linux-x64.tar.gz \
    --output "$previous_tar"
  printf '%s  %s\n' a9012a009f74f8192dfbf235ad932c8d09deeb0e33b4a38869bd54ff4972c389 "$previous_tar" |
    sha256sum --check --status
  printf 'SYNTHETIC_ROLLBACK_PREVIOUS_ARCHIVE_SHA256 %s\n' a9012a009f74f8192dfbf235ad932c8d09deeb0e33b4a38869bd54ff4972c389
  tar --extract --gzip --file="$previous_tar" --no-same-owner --directory="$previous_root"

  pg_number=$(admin -At -d postgres -c 'SHOW server_version_num;')
  [[ "$pg_number" == 170012 ]]
  for migration in runtime daily-watch answer-feedback request-usage research-delivery research-follow-ups household owner-memory; do
    # The original published base assets must match the current build exactly.
    cmp "$previous_root/dist/scripts/deploy/postgres-$migration.sql" "dist/scripts/deploy/postgres-$migration.sql"
    admin -d "$rollback_db" -v runtime_role="$role" < "dist/scripts/deploy/postgres-$migration.sql"
  done
  vector_version=$(admin -At -d "$rollback_db" -c "SELECT extversion FROM pg_extension WHERE extname='vector';")
  [[ "$vector_version" == 1.0.0 ]]
  printf 'SYNTHETIC_ROLLBACK_SCHEMA_VERSIONS postgres_num=%s vector=%s\n' "$pg_number" "$vector_version"
  for migration in daily-watch-archive daily-watch-prompt; do
    cmp "scripts/deploy/postgres-$migration.sql" "dist/scripts/deploy/postgres-$migration.sql"
    sha256sum "dist/scripts/deploy/postgres-$migration.sql"
    admin -d "$rollback_db" -v runtime_role="$role" < "dist/scripts/deploy/postgres-$migration.sql"
  done

  env -i PATH="$PATH" LANG=C HOME="$rollback_dir" \
    SYNTHETIC_PREVIOUS_RELEASE="$previous_root" SYNTHETIC_ROLLBACK_SCRATCH="$rollback_dir" \
    OPEN_ETF_AGENT_RUNTIME_STORE=postgres \
    OPEN_ETF_AGENT_RUNTIME_DATABASE_URL="postgresql://$role:$password@127.0.0.1:$port/$rollback_db" \
    node test/fixtures/rollback-watch-release.mjs
)
