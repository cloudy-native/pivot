# How many people a database size carries

What one Stephen stack on the Free plan (`STEPHEN_PLAN=free`) carries at each [database size](../README.md#choose-the-database-size),
measured on December 24, 2026 with `scripts/load-test.sh`. It ran against a throwaway Postgres, not Aurora, so read the
numbers as a guide, good to perhaps a factor of two.

| Size | People a day, History opened on every visit | People a day, History opened on one visit in four | What gives first |
| --- | --- | --- | --- |
| `nano` | 2,000 | 5,000 | Database CPU |
| `small` | 6,000 | 10,000 | Database CPU |
| `large` | 8,000 | 16,000 | The 20 Lambdas at once that Free allows, with database CPU at about 75% |

These are the highest steps without a refused or failed request where the database used 90% of its CPU or less. For `nano` and `small` in the second column that was
the highest step tried, at about 70%. On `nano` the slowest 5% of
requests took 1.0 s or more in the first column and 0.6 s in the second.

- **Connections are not a limit.** The API held at most 20, and Aurora gives `nano` 189.
- **Over the limit** requests queue, all 20 Lambdas fill up, and the next request is refused with a 503. None failed in the database.
- **History is the dearest thing to read.** A full page takes about 0.2 s of database CPU, and its counts 0.05 s more, against 5 ms for the
  whole snapshot. With History opened on every visit it is about 40% of all the load.
- **The gateway's 100 requests a second** come next, at roughly 27,000 people a day.

## What was run

The real API code (router, MCP tools, SQL, row-level security, triggers) with 2,000 workspaces of Free size: 3 projects, 40 to 160
tasks and one in ten with 300, plus notes, history and 60 sessions each; 1.9 GB in all. Steps of 60 seconds, after 12 to settle.

One person's day is a guess, at the top of `services/api/src/tests/load.rs`: 3 agent sessions of 11 calls, half of them with a tab open that
reads everything again after each change; 4 visits to the app with 4 tasks opened and 2 changed; 12% of the day in its busiest hour.

| | Measured or not |
| --- | --- |
| Queries, CPU per request, queueing | Measured |
| 1 ACU is 2 GB of memory; 189 and 823 connections | AWS documentation |
| 1 ACU is a quarter of a vCPU | Estimated from instance sizes (16 GB with 2 vCPUs). AWS doesn't publish it, and every number here scales with it |
| 10 ms for each Data API call, 15 ms for DynamoDB and the sockets | Assumed |
| 20 Lambdas, 100 requests a second | Taken from `infra/lib/config.ts` and modelled in the test |
| Waking from a pause, scaling up from 0 ACU, Aurora's storage | Not tested |

## Run it again

```sh
scripts/load-test.sh nano 1000,2000,4000
LOAD_HISTORY=0.25 scripts/load-test.sh small 4000,8000
```

It needs Docker, `psql` and Rust, starts its own database and removes it afterwards. It never touches AWS.
