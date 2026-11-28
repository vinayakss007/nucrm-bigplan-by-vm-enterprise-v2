/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
import { unwrapEnvelope } from './envelope';
import type {
  RequestFn,
  FileUploadInput,
  FileUploadResult,
  FileDownloadResult,
  Document,
  PaginatedResponse,
  ListOptions,
} from './types';

interface SignedFile {
  url: string;
  expires_in: number;
  mime_type: string;
  file_name: string;
}

export class FileSDK {
  constructor(private readonly request: RequestFn) {}

  /**
   * Upload a file. The `content` field must be base64-encoded for binary files.
   * The server uses `contentEncoding: 'base64'` to determine decoding.
   *
   * For large files (>10MB), prefer `uploadPresigned()` which provides a direct
   * upload URL that bypasses request body size limits.
   */
  async upload(
    file: FileUploadInput,
    entityType?: string,
    entityId?: string
  ): Promise<FileUploadResult> {
    const body: Record<string, unknown> = {
      name: file.name,
      content: file.content,
      contentEncoding: file.contentEncoding ?? 'base64',
      mimeType: file.mimeType,
    };
    if (entityType) body['entityType'] = entityType;
    if (entityId) body['entityId'] = entityId;
    return this.request<FileUploadResult>('POST', '/files/upload', body);
  }

  /**
   * Get a presigned URL for direct file upload. Use this for large files
   * to bypass API request body size limits. The returned URL accepts a PUT
   * request with the raw file bytes.
   *
   * @param fileName - Name of the file to upload
   * @param mimeType - MIME type of the file
   * @param sizeBytes - Declared size; the server validates it against its limits
   * @param entityType - Optional entity type to associate with
   * @param entityId - Optional entity ID to associate with
   * @returns Presigned upload URL and the file ID that will be assigned
   */
  async uploadPresigned(
    fileName: string,
    mimeType: string,
    sizeBytes: number,
    entityType?: string,
    entityId?: string
  ): Promise<{ uploadUrl: string; fileId: string; expiresAt: string }> {
    const body: Record<string, unknown> = { name: fileName, mimeType, sizeBytes };
    if (entityType) body['entityType'] = entityType;
    if (entityId) body['entityId'] = entityId;
    const raw = await this.request<unknown>('POST', '/documents', body);
    const result = unwrapEnvelope<{ document: { id: string }; uploadUrl: string }>(raw);
    return {
      uploadUrl: result.uploadUrl,
      fileId: result.document.id,
      expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
    };
  }

  /**
   * Get a presigned download URL for a file attachment. The server currently
   * issues 1-hour URLs; `expiresIn` is forwarded for forward compatibility.
   */
  private async signedUrl(fileId: string, expiresIn?: number): Promise<FileDownloadResult> {
    const params: Record<string, string> = { id: fileId };
    if (expiresIn !== undefined) params['expiresIn'] = String(expiresIn);
    const body = await this.request<unknown>('GET', '/files', undefined, params);
    const signed = unwrapEnvelope<SignedFile>(body);
    return {
      url: signed.url,
      expiresAt: new Date(Date.now() + signed.expires_in * 1000).toISOString(),
      name: signed.file_name,
      mimeType: signed.mime_type,
    };
  }

  async download(fileId: string): Promise<FileDownloadResult> {
    return this.signedUrl(fileId);
  }

  async getPresignedUrl(fileId: string, expiresIn?: number): Promise<string> {
    return (await this.signedUrl(fileId, expiresIn)).url;
  }

  async list(options?: { entityType?: string; entityId?: string } & ListOptions): Promise<PaginatedResponse<Document>> {
    const params: Record<string, string> = {};
    if (options?.entityType) params['entityType'] = options.entityType;
    if (options?.entityId) params['entityId'] = options.entityId;
    if (options?.page !== undefined) params['page'] = String(options.page);
    if (options?.limit !== undefined) params['limit'] = String(options.limit);
    return this.request<PaginatedResponse<Document>>('GET', '/files', undefined, params);
  }
}
