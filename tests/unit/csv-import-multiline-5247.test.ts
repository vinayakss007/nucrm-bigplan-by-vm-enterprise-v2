import { describe, it, expect } from 'vitest';
import { parseCsv } from '@/lib/import/csv';

describe('#5247 shared CSV import parser', () => {
  it('keeps newlines inside quoted fields in one row', () => {
    const rows = parseCsv('first_name,company,notes\nCara,"Multi, Inc","line one\nline two"\nBob,BomCo,hi\n');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ first_name: 'Cara', company: 'Multi, Inc', notes: 'line one\nline two' });
    expect(rows[1]!.first_name).toBe('Bob');
  });
  it('handles CRLF, escaped quotes, BOM and blank lines', () => {
    const rows = parseCsv('\ufeffFirst Name,Email\r\n"Al ""Big"" Z",a@b.co\r\n\r\n');
    expect(rows).toEqual([{ first_name: 'Al "Big" Z', email: 'a@b.co' }]);
  });
  it('returns [] when there is no data row', () => {
    expect(parseCsv('a,b\n')).toEqual([]);
    expect(parseCsv('')).toEqual([]);
  });
});
