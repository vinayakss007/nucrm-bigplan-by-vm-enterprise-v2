import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

describe('#4113: destructive list actions require confirmation', () => {
  it('lead deletion is wrapped in confirmThen', () => {
    const src = read('components', 'tenant', 'leads-client.tsx');
    const block = src.slice(src.indexOf('const deleteLead'), src.indexOf('const toggleSelect'));
    expect(block).toMatch(/await confirmThen\(/);
    expect(block).toMatch(/fetchJsonOrThrow\(`\/api\/tenant\/contacts\/\$\{leadId\}`/);
  });

  it('project unlink is wrapped in confirmThen', () => {
    const src = read('components', 'tenant', 'project-related-panel.tsx');
    const block = src.slice(src.indexOf('async function removeLink'), src.indexOf('const grouped'));
    expect(block).toMatch(/await confirmThen\('Unlink this record/);
  });

  it('lead-warming campaign archive is wrapped in confirmThen', () => {
    const src = read('app', 'tenant', 'ai', 'lead-warming', 'page.tsx');
    expect(src).toMatch(/archiveCampaign = \(id: string\) => confirmThen\(/);
    expect(src).toMatch(/Archive this campaign/);
  });
});
