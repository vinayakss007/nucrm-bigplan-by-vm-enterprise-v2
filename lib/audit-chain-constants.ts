/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * Constants shared by the audit write path, the chain verifier and migration
 * 0161 (#5184).
 *
 * The unique index `uq_audit_logs_chain` makes a forked chain impossible at the
 * database: two entries in one workspace cannot name the same predecessor. It
 * only covers rows created on or after AUDIT_CHAIN_UNIQUE_SINCE, because forks
 * that already exist must not be rewritten (editing an audit hash is itself
 * tampering). The verifier uses the same instant to tell those historical forks
 * apart from anything new.
 *
 * Keep this in step with the literal in drizzle/migrations/0161_audit_chain_unique.sql;
 * tests/unit/audit-chain-fork-5184.test.ts fails if they drift.
 */
export const AUDIT_CHAIN_UNIQUE_INDEX = 'uq_audit_logs_chain';
export const AUDIT_CHAIN_UNIQUE_SINCE = '2027-01-01T00:00:00.000Z';
