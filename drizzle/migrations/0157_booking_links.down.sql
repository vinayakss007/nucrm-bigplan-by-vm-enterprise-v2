-- 0157 rollback: remove public booking links and bookings.
--
-- bookings references booking_links, so it is dropped first. Every index and
-- policy goes with its table. Safe to re-run.

DROP TABLE IF EXISTS "bookings";
DROP TABLE IF EXISTS "booking_links";
