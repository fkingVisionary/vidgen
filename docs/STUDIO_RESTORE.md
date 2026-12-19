# Studio recovery drill

Use this local check to prove that a fresh studio can survive loss of its source database and media directory. It uses fictional customers, synthetic bytes and a temporary PostgreSQL cluster. It never starts the API, a worker, an editor or a provider.

## Run the check

Use the repository's Node version with dependencies installed. Run as a non-root user on Linux or macOS with a matching pair of `initdb` and `postgres` binaries on `PATH`. Allow space for two small clusters in the temporary directory.

```sh
node scripts/studio-restore.mjs
node --test scripts/studio-restore.test.mjs
```

The first command takes no arguments. It ignores existing connection settings, uses fresh credentials and listens only on loopback. The second command also tests rejection of supplied destinations, interruption, isolation from an unrelated database listener and detection of altered, missing or linked files.

1. The drill runs the repository's migration SQL on an empty cluster. It creates two customer profiles with campaign attribution, plan waitlists, membership history, series slots and orders, one reserved payment, one settlement, a rights case, a spending stop and an unfinished job with a saved checkpoint.
2. After PostgreSQL confirms a clean shutdown, the drill copies the entire cluster and two separate synthetic media objects. It compares the file inventory and SHA-256 checksums before removing the disposable source.
3. It restores into a new directory, checks the copied bytes and starts the restored cluster with read-only transactions. It verifies that each customer still owns the right project, series and media, compares the complete fixture rows and rechecks the backup.
4. The process exits successfully only after verification and cleanup. Treat an interruption, incomplete output or nonzero exit as a failed drill.

A passing drill checks local recovery mechanics for this build. It leaves no durable backup. It does not establish the recoverability of a hosted snapshot, object store, payment service or production credentials. The media fixtures test storage integrity only. Use the [local rehearsal](STUDIO_REHEARSAL.md) for MP4 checks.

## Recovery checklist for a separate customer studio

Prepare the recovery plan independently for each workspace. Record an acceptable period of data loss and an acceptable time to restore service. Test against a separate recovery environment when authorised.

### Before a recovery

- Record the workspace binding, application revision, migration version, database engine version, snapshot time and last verified restore date. Identify who can recover the encryption keys and who can authorise reopening.
- Keep database recovery points and versioned private media backups. Record each object key, version, size and checksum alongside the corresponding recovery point. Include private masters, captions, thumbnails and other package files. Retain the matching record of expiring links, rights restrictions and deletion requests.
- Protect backup access separately from normal worker credentials. Set retention and expiry for database copies and object versions. Keep a record of erasures and revoked access that can be replayed after recovery.
- For a running managed database, use its supported snapshot or point-in-time recovery process. The file copy in this drill requires a stopped, disposable cluster. Copying files from a running database can produce an inconsistent backup.

### Restore and verify

1. Keep intake closed and spending paused. Isolate the recovery environment from production networking, credentials, callbacks, scheduled jobs and publishing. Ensure only one environment can process work.
2. Restore the database into a clean target and the matching object versions into separate private storage. Compare the workspace binding, schema and backup inventory. Quarantine missing objects and checksum mismatches.
3. Reapply deletions, restrictions and revocations since the recovery point. Check two unrelated customer accounts and verify that each can access only its own orders, calendar and approved downloads.
4. Reconcile payment events, refunds, disputes, credit lots, allocations, holds and settlements against independent records. Check unresolved provider calls and late charges. Keep each uncertain charge at its reserved maximum. Preserve job leases, checkpoints, approval versions and request identifiers until reconciliation is complete.
5. Confirm that scheduled quotes since the recovery point have not already been issued. Verify the delivery checksum and approved version on a recovered download. Run the billing audit and inspect held orders and spending incidents in [Studio operations](STUDIO_OPERATIONS.md).
6. Record the recovery point, actual data gap, elapsed restore time, discrepancies and sign-off. Block the switch if ownership, delivery integrity or account balances remain uncertain. After approval, restore access in stages. Resume automation and reopen intake separately. Check the first new order for duplicate requests and charges.
