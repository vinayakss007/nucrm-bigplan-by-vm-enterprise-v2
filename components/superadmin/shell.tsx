/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState, useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';
import SuperAdminSidebar from './sidebar';
import SuperAdminHeader from './header';
import { useEscapeKey, useFocusTrap } from '@/lib/a11y';

interface ShellUser { full_name?: string | null; email?: string | null }
interface ShellStats { open_errors?: number; active_tenants?: number; total_tenants?: number }

export default function SuperAdminShell({ user, stats, children }: { user: ShellUser | null; stats: ShellStats | null; children: React.ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  useEscapeKey(() => setMobileOpen(false), mobileOpen);
  useFocusTrap(drawerRef, mobileOpen);

  // Do not leave the mobile drawer covering the page after a navigation.
  useEffect(() => { setMobileOpen(false); }, [pathname]);
  
  useEffect(() => {
    const saved = localStorage.getItem('superadmin_sidebar_collapsed');
    if (saved === 'true') setCollapsed(true);
  }, []);
  
  const toggle = () => {
    if (window.innerWidth < 768) {
      setMobileOpen(o => !o);
    } else {
      setCollapsed(o => {
        const next = !o;
        localStorage.setItem('superadmin_sidebar_collapsed', String(next));
        return next;
      });
    }
  };

  return (
    <div className="dark flex h-screen overflow-hidden bg-background">
      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          role="button"
          tabIndex={0}
          aria-label="Close navigation"
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm md:hidden"
          onClick={() => setMobileOpen(false)}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMobileOpen(false); } }}
        />
      )}

      {/* Sidebar - Desktop */}
      <div className="hidden md:block">
        <SuperAdminSidebar profile={user} collapsed={collapsed} onToggle={toggle} />
      </div>

      {/* Sidebar - Mobile Drawer */}
      {mobileOpen && (
        <div
          ref={drawerRef}
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation"
          className="fixed inset-y-0 left-0 z-50 transition-transform duration-300 md:hidden translate-x-0"
        >
          <SuperAdminSidebar profile={user} collapsed={false} onToggle={() => setMobileOpen(false)} />
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <SuperAdminHeader profile={user} stats={stats} onToggleSidebar={toggle} />
        <main id="main-content" tabIndex={-1} className="flex-1 overflow-y-auto scrollbar-thin p-4 sm:p-5 bg-background focus:outline-none" role="main">
          {children}
        </main>
      </div>
    </div>
  );
}
