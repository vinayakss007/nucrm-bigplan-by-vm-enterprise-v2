/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ModuleProvider, useModules, type ModuleInfo } from '@/lib/modules/client-gate';

function Probe() {
  const { hasModule, loaded } = useModules();
  return <span>{`${loaded ? 'loaded' : 'pending'}:${hasModule('ai-assistant') ? 'ai-on' : 'ai-off'}:${hasModule('forms-builder') ? 'forms-on' : 'forms-off'}`}</span>;
}

describe('ModuleProvider server initialModules', () => {
  it('exposes active modules on first render without a client fetch (sidebar gating)', () => {
    const initial: ModuleInfo[] = [
      { id: 'ai-assistant', name: 'AI Assistant', status: 'active', category: 'ai', icon: '🤖', features: [], enabledFeatures: [] },
      { id: 'forms-builder', name: 'Forms Builder', status: 'available', category: 'utility', icon: '📋', features: [], enabledFeatures: [] },
    ];
    const html = renderToString(<ModuleProvider initialModules={initial}><Probe /></ModuleProvider>);
    expect(html).toContain('loaded:ai-on:forms-off');
  });

  it('reports not-loaded with no initial modules, so consumers do not flash a wrong state', () => {
    const html = renderToString(<ModuleProvider><Probe /></ModuleProvider>);
    expect(html).toContain('pending:ai-off:forms-off');
  });
});
