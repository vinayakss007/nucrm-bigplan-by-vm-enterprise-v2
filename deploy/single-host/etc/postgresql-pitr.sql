-- Continuous WAL archiving for point-in-time recovery (requires a PostgreSQL restart).
ALTER SYSTEM SET archive_mode = 'on';
ALTER SYSTEM SET archive_command = '/usr/local/bin/nucrm-wal-archive.sh %p %f';
ALTER SYSTEM SET archive_timeout = '300';   -- a quiet database still archives at least every 5 minutes
ALTER SYSTEM SET wal_compression = 'on';
