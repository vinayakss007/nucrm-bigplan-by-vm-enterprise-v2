-- Down for 0162: restore the previous display names, only on rows that still
-- carry the names 0162 set.
DO $$
BEGIN
  PERFORM set_config('app.is_super_admin', 'true', true);
  UPDATE plans SET name = 'Starter', updated_at = now()
   WHERE id = 'starter' AND name = 'Pro';
  UPDATE plans SET name = 'Professional', updated_at = now()
   WHERE id = 'pro' AND name = 'Business';
END $$;
