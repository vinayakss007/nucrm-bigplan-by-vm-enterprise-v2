/*! NuCRM Enterprise — Property of abetworks.in. Proprietary & confidential. */
/**
 * The one banner for a read that did not answer (#2872 / #2841).
 *
 * `stale` (an error with data on screen) and `failed` (nothing behind it) are
 * separate states: the banner used to claim the latter over the former. An
 * empty list means `emptyMeans`; this message means the request did not
 * succeed.
 */
export default function ReadFailure({ what, error, data, emptyMeans, onRetry }: {
  what: string; error: Error | null; data: unknown; emptyMeans: string; onRetry: () => void;
}) {
  const reason = error?.message || 'no response from the server';
  const stale = Boolean(error) && Boolean(data);
  return (
    <div role="alert" className="m-4 rounded-lg border border-red-800 bg-red-900/20 p-4 text-sm text-red-300 flex items-start justify-between gap-3">
      <span>
        {stale
          ? `Could not refresh the ${what}, so what is on screen is the last read: ${reason}. That read succeeded, so what it shows is real — just not current.`
          : `Failed to load ${what}: ${reason}. An empty list would mean ${emptyMeans}; this message means the request did not succeed.`}
      </span>
      <button onClick={onRetry} className="underline shrink-0">Try again</button>
    </div>
  );
}
