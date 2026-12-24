#!/usr/bin/env bash
# Load-test the API against a throwaway Postgres in Docker, held to what a database size gets (docs/load-test.md).
#   scripts/load-test.sh nano|small|large [users a day, by step: 1000,2000,4000]
# LOAD_WORKSPACES, LOAD_SECS, LOAD_HISTORY, LOAD_LAMBDAS and the like are read by services/api/src/tests/load.rs.
# Never touches AWS. Needs Docker, psql and Rust.
set -euo pipefail
size=${1:?size: nano, small or large}
users=${2:-1000,2000,4000,8000}
# ACUs, and the max_connections Aurora gives that many (400 for 2 ACUs is our estimate; AWS lists 1 and 4).
case "$size" in
  nano) acu=1 connections=189 ;;
  small) acu=2 connections=400 ;;
  large) acu=4 connections=823 ;;
  *) echo "unknown size: $size" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/.."
name="pivot-load-$size" port=${LOAD_PORT:-55432}
export LOAD_USERS=$users LOAD_WORKSPACES=${LOAD_WORKSPACES:-2000}
export PIVOT_LOAD_PG="postgres://postgres@localhost:$port/pivot"

(cd services && cargo test --release --locked -p api --no-run)
trap 'docker rm -fv "$name" >/dev/null 2>&1' EXIT
docker run -d --name "$name" -p "127.0.0.1:$port:5432" -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=pivot \
  --shm-size="$((acu + 1))g" pgvector/pgvector:pg17 -c "max_connections=$connections" -c "shared_buffers=${acu}GB" >/dev/null
until psql "$PIVOT_LOAD_PG" -c "SELECT 1" >/dev/null 2>&1; do sleep 1; done
sleep 2
# Any test that opens the database applies the migrations.
(cd services && PIVOT_TEST_PG="$PIVOT_LOAD_PG" cargo test --release --locked -q -p api issue_lifecycle)
psql "$PIVOT_LOAD_PG" -q -v ON_ERROR_STOP=1 -v "n=$LOAD_WORKSPACES" -f services/api/src/tests/load.sql

# A quarter of a CPU and 2 GB for each ACU. Short periods, so a small share isn't handed out in 100 ms lumps.
docker update --cpu-period 10000 --cpu-quota "$((acu * 2500))" --memory "$((acu * 2))g" --memory-swap "$((acu * 2))g" "$name" >/dev/null
id=$(docker inspect "$name" -f '{{.Id}}')
for f in "/sys/fs/cgroup/cpuacct/docker/$id/cpuacct.usage" "/sys/fs/cgroup/system.slice/docker-$id.scope/cpu.stat" "/sys/fs/cgroup/docker/$id/cpu.stat"; do
  if [ -r "$f" ]; then export LOAD_CPU=$f; fi
done
[ -n "${LOAD_CPU:-}" ] || echo "Can't read the container's CPU use here (Docker Desktop): that column will be 0." >&2
(cd services && cargo test --release --locked -q -p api load::load -- --ignored --nocapture)
