# Migration Failure Modes

## Edited Applied Migration

If a migration file changes after being recorded in `schema_migrations`, the runner stops with a checksum error.

Expected response: create a new migration instead of editing the applied one.

## Applied Migration Missing From Disk

If PostgreSQL records a migration that no longer exists in the repository, the runner stops.

Expected response: restore the migration file or intentionally repair the database history after investigation.

## SQL Failure Mid-Migration

Each migration file runs inside one transaction. If its SQL fails, the runner rolls that migration back and does not insert its metadata row.

Expected response: fix the migration and rerun.

## Long-Running Migration

The current runner does not yet enforce statement timeouts.

Expected response: keep early migrations small; add timeout configuration before introducing expensive backfills or index builds.
