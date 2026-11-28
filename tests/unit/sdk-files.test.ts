import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RequestFn } from '@/lib/sdk/types';

describe('sdk/files', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
  });

  const mockRequest = vi.fn();

  it('upload sends file with entityType and entityId', async () => {
    mockRequest.mockResolvedValue({ fileId: 'f-1', url: 'https://files.crm.com/f-1' });
    const { FileSDK } = await import('@/lib/sdk/files');
    const sdk = new FileSDK(mockRequest as unknown as RequestFn);
    const result = await sdk.upload(
      { name: 'doc.pdf', content: 'base64...', mimeType: 'application/pdf' },
      'deal', 'deal-1'
    );
    expect(mockRequest).toHaveBeenCalledWith('POST', '/files/upload', {
      name: 'doc.pdf', content: 'base64...', contentEncoding: 'base64', mimeType: 'application/pdf',
      entityType: 'deal', entityId: 'deal-1',
    });
    expect(result.fileId).toBe('f-1');
  });

  it('upload works without entityType/entityId', async () => {
    mockRequest.mockResolvedValue({ fileId: 'f-2', url: 'https://files.crm.com/f-2' });
    const { FileSDK } = await import('@/lib/sdk/files');
    const sdk = new FileSDK(mockRequest as unknown as RequestFn);
    await sdk.upload({ name: 'img.png', content: 'base64...', mimeType: 'image/png' });
    expect(mockRequest).toHaveBeenCalledWith('POST', '/files/upload', {
      name: 'img.png', content: 'base64...', contentEncoding: 'base64', mimeType: 'image/png',
    });
  });

  it('uploadPresigned returns the signed PUT URL from the real documents route', async () => {
    mockRequest.mockResolvedValue({ data: {
      document: { id: 'f-3' },
      uploadUrl: 'https://presigned.example.com/upload',
    } });
    const { FileSDK } = await import('@/lib/sdk/files');
    const sdk = new FileSDK(mockRequest as unknown as RequestFn);
    const result = await sdk.uploadPresigned('video.mp4', 'video/mp4', 1024, 'deal', 'deal-2');
    expect(mockRequest).toHaveBeenCalledWith('POST', '/documents', {
      name: 'video.mp4', mimeType: 'video/mp4', sizeBytes: 1024, entityType: 'deal', entityId: 'deal-2',
    });
    expect(result.uploadUrl).toContain('presigned');
    expect(result.fileId).toBe('f-3');
    expect(Number.isNaN(Date.parse(result.expiresAt))).toBe(false);
  });

  it('download uses the real GET /files?id= route and unwraps its envelope', async () => {
    mockRequest.mockResolvedValue({ data: {
      url: 'https://presigned.example.com/dl/f-1',
      expires_in: 3600,
      mime_type: 'application/pdf',
      file_name: 'doc.pdf',
    } });
    const { FileSDK } = await import('@/lib/sdk/files');
    const sdk = new FileSDK(mockRequest as unknown as RequestFn);
    const result = await sdk.download('f-1');
    expect(mockRequest).toHaveBeenCalledWith('GET', '/files', undefined, { id: 'f-1' });
    expect(result.url).toContain('presigned');
    expect(result.name).toBe('doc.pdf');
    expect(result.mimeType).toBe('application/pdf');
    expect(Number.isNaN(Date.parse(result.expiresAt))).toBe(false);
  });

  it('getPresignedUrl returns the signed URL from GET /files?id=', async () => {
    mockRequest.mockResolvedValue({ data: {
      url: 'https://presigned.example.com/dl/f-1',
      expires_in: 3600,
      mime_type: 'application/pdf',
      file_name: 'doc.pdf',
    } });
    const { FileSDK } = await import('@/lib/sdk/files');
    const sdk = new FileSDK(mockRequest as unknown as RequestFn);
    const result = await sdk.getPresignedUrl('f-1', 3600);
    expect(mockRequest).toHaveBeenCalledWith('GET', '/files', undefined, { id: 'f-1', expiresIn: '3600' });
    expect(result).toContain('presigned');
  });

  it('list calls request with options', async () => {
    mockRequest.mockResolvedValue({ data: [], total: 0, page: 1, limit: 20 });
    const { FileSDK } = await import('@/lib/sdk/files');
    const sdk = new FileSDK(mockRequest as unknown as RequestFn);
    const result = await sdk.list({ entityType: 'deal', entityId: 'deal-1', page: 1, limit: 10 });
    expect(mockRequest).toHaveBeenCalledWith('GET', '/files', undefined, {
      entityType: 'deal', entityId: 'deal-1', page: '1', limit: '10',
    });
    expect(result.total).toBe(0);
  });
});
