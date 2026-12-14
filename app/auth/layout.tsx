/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * #4496: the root layout mounts <SkipLink /> on every page, and it navigates
 * to `#main-content`. Tenant/superadmin/marketing/portal shells each render
 * that landmark; the auth routes had none, so the skip link was dead there.
 * This layout supplies the landmark (auth pages are self-centering cards, so
 * no padding/max-width belongs here).
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main id="main-content" tabIndex={-1} className="focus:outline-none">
      {children}
    </main>
  );
}
