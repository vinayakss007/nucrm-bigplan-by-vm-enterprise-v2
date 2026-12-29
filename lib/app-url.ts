/**
 * Resolve the public app URL with a production guard (#1261).
 *
 * A silent `localhost:3000` fallback in production breaks password-reset
 * emails, OAuth redirects and invites. In development the localhost default
 * is kept for convenience; anywhere else a missing NEXT_PUBLIC_APP_URL is a
 * hard error so misconfiguration surfaces immediately.
 */
/** Read an env var by name at request time (a computed key is never replaced at build time). */
function readEnv(name: string): string | undefined {
  return process.env[name] || undefined;
}

/**
 * `NEXT_PUBLIC_APP_URL` as the running server sees it.
 *
 * In server code bundled by Next, a literal `process.env.NEXT_PUBLIC_APP_URL` is
 * replaced by the value present at BUILD time. Verify, reset, invite, sequence and
 * cron email links therefore kept the build machine's URL: changing the domain
 * needed a rebuild, and the simulation's emails linked to production. Server code
 * reads it through here instead.
 */
export function runtimeAppUrlEnv(): string | undefined {
  return readEnv('NEXT_PUBLIC_APP_URL');
}

export function getAppUrl(): string {
  const url = runtimeAppUrlEnv();
  if (url) return url.replace(/\/+$/, '');
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error(
      '[config] NEXT_PUBLIC_APP_URL is required in production — refusing to fall back to localhost (emails/OAuth/invites would break).',
    );
  }
  return 'http://localhost:3000';
}
