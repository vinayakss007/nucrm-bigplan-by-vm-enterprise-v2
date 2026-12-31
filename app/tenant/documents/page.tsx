/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import { EmptyState } from '@/components/shared/empty-state';
import { FolderOpen } from 'lucide-react';
import { formatDate } from '@/lib/utils';
import { useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { verifyUploadedDocument } from '@/lib/documents/verify-upload';
import { putToPresignedUrl } from '@/lib/documents/upload';
import InlineErrorState from '@/components/shared/inline-error-state';

interface DocumentFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: string;
  createdAt: string;
  folderId: string | null;
}

interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
}

interface DocumentsData { documents?: DocumentFile[]; folders?: Folder[] }

export default function DocumentsPage() {
  const queryClient = useQueryClient();
  const [currentFolder, setCurrentFolder] = useState<string | null>(null);
  const [breadcrumb, setBreadcrumb] = useState<{ id: string | null; name: string }[]>([
    { id: null, name: 'Root' },
  ]);
  const [uploading, setUploading] = useState(false);
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // #1328: folder listing via TanStack Query (was raw fetch + useEffect). The
  // folder id is part of the query key so navigating folders refetches/caches.
  const DOCUMENTS_QUERY = ['tenant', 'documents', currentFolder] as const;
  const { data: envelope, isLoading: loading, error: envelopeError, refetch: refetchDocuments } = useApiQuery<{ data?: DocumentsData }>(
    DOCUMENTS_QUERY,
    `/api/tenant/documents?${new URLSearchParams(currentFolder ? { folderId: currentFolder } : {})}`,
  );
  const documents: DocumentFile[] = envelope?.data?.documents ?? [];
  const folders: Folder[] = envelope?.data?.folders ?? [];
  // #2872: this page decides its file list by length before it decides it by error — `documents.length
  // > 0` comes first, so the ordinary state here (upload, create-folder and delete all invalidate this
  // query) renders the last read and says nothing about the refresh that refused it. For delete that is
  // worse than a missing banner: the file the operator just removed is still listed, the green "Document
  // deleted" strip is on screen agreeing with it, and there is no reason on the page to doubt either.
  const failed = Boolean(envelopeError) && !envelope;
  const stale = Boolean(envelopeError) && Boolean(envelope);
  const reason = envelopeError?.message || 'no response from the server';

  const loadDocuments = () =>
    queryClient.invalidateQueries({ queryKey: ['tenant', 'documents'] });

  function navigateToFolder(folder: Folder) {
    setCurrentFolder(folder.id);
    setBreadcrumb(prev => [...prev, { id: folder.id, name: folder.name }]);
  }

  function navigateToBreadcrumb(index: number) {
    const item = breadcrumb[index];
    if (!item) return;
    setCurrentFolder(item.id);
    setBreadcrumb(prev => prev.slice(0, index + 1));
  }

  async function handleUpload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploading(true);
    setMessage(null);

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]!;
        // #3408: a refused metadata create or a failed presigned PUT used to
        // fall through to the unconditional "uploaded successfully" below. The
        // canonical client throws with the server's message so the operator is
        // told the bytes did not land.
        const { data } = await fetchJsonOrThrow<{ data: { uploadUrl?: string; document?: { id: string } } }>('/api/tenant/documents', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: file.name,
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: file.size,
            folderId: currentFolder,
          }),
        });
        // Upload file to presigned URL
        if (data.uploadUrl) {
          const put = await putToPresignedUrl(data.uploadUrl, file, file.type || 'application/octet-stream');
          if (!put.ok) {
            throw new Error(`Could not store ${file.name}: ${put.error.message}`);
          }
          // #3297 — the row holds the size this page declared, not the size the
          // store received. Settle it, or the workspace keeps reporting a usage
          // figure nobody measured.
          if (data.document?.id) await verifyUploadedDocument(data.document.id);
        }
      }
      setMessage({ type: 'success', text: `${files.length} file(s) uploaded successfully` });
      await loadDocuments();
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Failed to upload files' });
    } finally {
      setUploading(false);
    }
  }

  async function createFolder() {
    if (!newFolderName.trim()) return;
    try {
      await fetchJsonOrThrow('/api/tenant/documents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newFolderName.trim(), folderId: currentFolder, createFolder: true }),
      });
      setNewFolderName('');
      setShowNewFolder(false);
      await loadDocuments();
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Failed to create folder' });
    }
  }

  async function deleteDocument(id: string) {
    await confirmThen('Delete this document?', async () => {
      try {
        await fetchJsonOrThrow(`/api/tenant/documents?id=${id}`, { method: 'DELETE' });
        await loadDocuments();
        setMessage({ type: 'success', text: 'Document deleted' });
      } catch (err) {
        setMessage({ type: 'error', text: err instanceof Error ? err.message : 'Failed to delete document' });
      }
    });
  }

  function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function getFileIcon(mimeType: string): string {
    if (mimeType.startsWith('image/')) return '🖼️';
    if (mimeType.startsWith('video/')) return '🎬';
    if (mimeType.includes('pdf')) return '📕';
    if (mimeType.includes('spreadsheet') || mimeType.includes('excel')) return '📊';
    if (mimeType.includes('document') || mimeType.includes('word')) return '📄';
    return '📎';
  }

  if (loading) {
    return (
      <div className="animate-pulse space-y-4">
        <div className="h-7 w-48 bg-muted rounded-xl" />
        <div className="h-40 bg-muted rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Documents</h1>
        <div className="flex gap-2">
          <button
            onClick={() => setShowNewFolder(!showNewFolder)}
            className="px-3 py-2 text-sm bg-secondary text-secondary-foreground rounded-lg hover:bg-secondary/80"
          >
            New Folder
          </button>
          <label className="px-3 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 cursor-pointer">
            Upload Files
            <input
              type="file"
              multiple
              className="hidden"
              onChange={(e) => handleUpload(e.target.files)}
              disabled={uploading}
            />
          </label>
        </div>
      </div>

      {message && (
        <div className={`p-3 rounded-lg text-sm ${message.type === 'success' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>
          {message.text}
        </div>
      )}

      {/* Breadcrumb */}
      <nav className="flex gap-1 text-sm text-muted-foreground">
        {breadcrumb.map((item, i) => (
          <span key={i} className="flex items-center gap-1">
            {i > 0 && <span>/</span>}
            <button
              onClick={() => navigateToBreadcrumb(i)}
              className="hover:text-foreground hover:underline"
            >
              {item.name}
            </button>
          </span>
        ))}
      </nav>

      {/* New folder form */}
      {showNewFolder && (
        <div className="flex gap-2 items-center p-3 bg-muted/50 rounded-lg">
          <input
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Folder name"
            className="flex-1 px-3 py-1.5 border rounded-lg text-sm"
            onKeyDown={(e) => e.key === 'Enter' && createFolder()}
          />
          <button onClick={createFolder} className="px-3 py-1.5 text-sm bg-primary text-primary-foreground rounded-lg">
            Create
          </button>
          <button onClick={() => setShowNewFolder(false)} className="px-3 py-1.5 text-sm text-muted-foreground">
            Cancel
          </button>
        </div>
      )}

      {/* Drop zone */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          handleUpload(e.dataTransfer.files);
        }}
        className={`border-2 border-dashed rounded-xl p-6 sm:p-8 text-center transition-colors ${
          dragOver ? 'border-primary bg-primary/5' : 'border-border'
        }`}
      >
        <p className="text-muted-foreground text-sm">
          {uploading ? 'Uploading...' : 'Drag and drop files here, or use the Upload button'}
        </p>
      </div>

      {stale && (
        <InlineErrorState
          message={`Could not refresh this folder, so what is listed below is the last read: ${reason}. A file you just deleted may still appear here.`}
          onRetry={refetchDocuments}
        />
      )}
      {/* Folders */}
      {folders.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
          {folders.map(folder => (
            <button
              key={folder.id}
              onClick={() => navigateToFolder(folder)}
              className="flex flex-col items-center gap-1 p-4 rounded-lg border hover:bg-muted/50 transition-colors"
            >
              <span className="text-3xl">📁</span>
              <span className="text-xs font-medium truncate w-full text-center">{folder.name}</span>
            </button>
          ))}
        </div>
      )}

      {/* Files */}
      {documents.length > 0 ? (
        <div className="admin-card overflow-hidden">
          <div className="divide-y divide-border">
            {documents.map(doc => (
              <div key={doc.id} className="flex items-center gap-4 px-4 py-3 hover:bg-muted/30">
                <span className="text-xl">{getFileIcon(doc.mimeType)}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{doc.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatSize(doc.sizeBytes)} &middot; {formatDate(doc.createdAt)}
                  </p>
                </div>
                <button
                  onClick={() => deleteDocument(doc.id)}
                  className="text-xs text-red-600 hover:text-red-700 px-2 py-1 rounded"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : failed ? (
        <InlineErrorState message={`Failed to load this folder: ${reason}`} onRetry={refetchDocuments} />
      ) : (
        folders.length === 0 && (
          <EmptyState icon={FolderOpen} title="No documents yet" description="Upload files with the button above, or create a folder to organise them." actionLabel="New folder" onAction={() => setShowNewFolder(true)} />
        )
      )}
    </div>
  );
}
