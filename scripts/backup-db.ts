#!/usr/bin/env node
/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Database Backup Script
 * Run: npx tsx scripts/backup-db.ts
 *
 * Thin CLI over lib/backups/backup-service.ts createBackup(), so a manual
 * or runbook dump is byte-for-byte the same artefact the cron route makes:
 * custom-format pg_dump (PP-014 dump-role assertion included), recorded in
 * backup_records with checksum, optionally encrypted and uploaded off-site.
 * It previously ran its own plain-SQL pg_dump and wrote no record, which
 * made its output unverifiable — scripts/verify-backup.ts restores with
 * pg_restore (custom format) and looks the artefact up by its completed
 * backup_records row, so script dumps could never pass verification
 * (proven by scratch drill, #4379).
 *
 * RETENTION (#2233 follow-up): local copies are never deleted by this
 * script. They are kept forever — pruning the local disk is a human decision,
 * not a nightly side effect — and the offsite copy is expired only by the
 * scheduled tiered purge, which refuses to touch anything younger than
 * MIN_RETENTION_DAYS (2 years).
 *
 * Env vars:
 *   DATABASE_URL           – app connection (records the backup row)
 *   BACKUP_DATABASE_URL    – BYPASSRLS dump role (see #3255; falls back to
 *                            DATABASE_URL, which then fails the PP-014 assert
 *                            loudly instead of dumping zero tenant rows)
 *   BACKUP_LOCAL_DIR       – local backup directory (default handled by
 *                            lib/backups/paths; set somewhere durable)
 *   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
 *                          – off-site upload when configured
 *   BACKUP_ENCRYPTION_KEY  – encrypt the dump before upload when set
 */

import { createBackup } from '../lib/backups/backup-service';

createBackup({ backupType: 'full', initiatedAuto: false })
  .then((result) => {
    const mb = (result.sizeBytes / 1024 / 1024).toFixed(2);
    console.log(`[Backup] Complete! ${result.filename} (${mb} MB)`);
    console.log(`[Backup] Recorded backup ${result.id} — verify with: npm run backup:verify`);
  })
  .catch((err: unknown) => {
    console.error('[Backup] Failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
