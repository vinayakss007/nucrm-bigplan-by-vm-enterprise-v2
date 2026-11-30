import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFormSchema } from '@/lib/api/schemas';

vi.mock('@/lib/tenant/context', () => ({ requireTenantCtx: vi.fn() }));

const read = (...parts: string[]) => readFileSync(join(process.cwd(), ...parts), 'utf8');

const payload = {
  name: 'Contact us',
  fields: [{ id: 'email', label: 'Email', type: 'email' }],
  settings: {
    success_message: 'We will call you back',
    submit_button_text: 'Send request',
    theme_color: '#123456',
  },
};

describe('#4120: builder settings survive creation and reach the public form', () => {
  it('the create schema keeps all builder settings keys', () => {
    const parsed = createFormSchema.parse(payload);
    expect(parsed.settings).toEqual(payload.settings);
  });

  it('rejects an invalid theme colour instead of silently dropping it', () => {
    expect(() => createFormSchema.parse({ ...payload, settings: { theme_color: 'red' } })).toThrow();
  });

  it('the POST route uses the supplied settings object', () => {
    const route = read('app', 'api', 'tenant', 'forms', 'route.ts');
    expect(route).toMatch(/const formSettings = v\.settings \?\? /);
  });

  it('the public page selects forms.settings, not the two dead columns', () => {
    const page = read('app', 'forms', 'public', '[id]', 'page.tsx');
    expect(page).toMatch(/settings: forms\.settings/);
    expect(page).not.toMatch(/successMessage: forms\.successMessage/);
    expect(page).not.toMatch(/redirectUrl: forms\.redirectUrl/);
    const client = read('app', 'forms', 'public', '[id]', 'public-form-client.tsx');
    expect(client).toMatch(/settings\.submit_button_text/);
    expect(client).toMatch(/settings\.theme_color/);
  });
});
