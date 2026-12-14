/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { Plug, Copy, Check, Play, Loader2, Key, Power, Terminal, ShieldCheck } from 'lucide-react';
import toast from 'react-hot-toast';
import InlineErrorState from '@/components/shared/inline-error-state';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { useModules } from '@/lib/modules/client-gate';
import { useApiQuery } from '@/lib/query/client';
import { cn } from '@/lib/utils';

interface McpToolItem {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  permission: string | null;
  apiScope: string | null;
  sampleArgs: Record<string, unknown>;
}

interface McpInfoEnvelope {
  ok?: boolean;
  data?: {
    endpoint: string;
    transport: string;
    module: string;
    moduleEnabled: boolean;
    tools: McpToolItem[];
  };
}

interface McpRpcResponse {
  result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
  error?: { code?: number; message?: string };
}

export default function TenantMcpPage() {
  const queryClient = useQueryClient();
  const { refresh: refreshModules } = useModules();
  const queryKey = ['tenant', 'mcp'] as const;

  const { data, isLoading, error, refetch } = useApiQuery<McpInfoEnvelope>(queryKey, '/api/v1/mcp', {
    retry: false,
  });

  const info = data?.data;
  const failed = Boolean(error) && !data;
  const stale = Boolean(error) && Boolean(data);
  const reason = error?.message || 'no response from the server';

  const tools = info?.tools ?? [];
  const moduleEnabled = info?.moduleEnabled ?? false;

  const [enabling, setEnabling] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [selectedTool, setSelectedTool] = useState<string>('crm_workspace_info');
  const [argsText, setArgsText] = useState<string>('{}');
  const [running, setRunning] = useState(false);
  const [output, setOutput] = useState<string | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-domain.com';
  const endpointUrl = `${origin}${info?.endpoint ?? '/api/v1/mcp'}`;
  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        nucrm: {
          url: endpointUrl,
          headers: { Authorization: 'Bearer ak_live_YOUR_API_KEY' },
        },
      },
    },
    null,
    2,
  );

  const copyText = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const enableModule = async () => {
    setEnabling(true);
    try {
      await fetchJsonOrThrow('/api/tenant/modules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ module_id: 'mcp-server' }),
      });
      toast.success('MCP Server module enabled');
      await refreshModules();
      queryClient.invalidateQueries({ queryKey });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to enable MCP Server module');
    } finally {
      setEnabling(false);
    }
  };

  const pickTool = (tool: McpToolItem) => {
    setSelectedTool(tool.name);
    setArgsText(JSON.stringify(tool.sampleArgs ?? {}, null, 2));
    setOutput(null);
    setRunError(null);
  };

  const runTool = async () => {
    setRunError(null);
    setOutput(null);
    let parsedArgs: Record<string, unknown>;
    try {
      parsedArgs = argsText.trim() ? (JSON.parse(argsText) as Record<string, unknown>) : {};
    } catch {
      setRunError('Arguments must be valid JSON.');
      return;
    }

    setRunning(true);
    try {
      const rpc = await fetchJsonOrThrow<McpRpcResponse>('/api/v1/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'tools/call',
          params: { name: selectedTool, arguments: parsedArgs },
        }),
      });
      if (rpc.error) {
        setRunError(rpc.error.message || 'MCP call returned an error');
      } else {
        const text = rpc.result?.content?.map((c) => c.text ?? JSON.stringify(c)).join('\n') ?? JSON.stringify(rpc, null, 2);
        if (rpc.result?.isError) setRunError(text);
        else setOutput(text);
      }
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Failed to execute MCP tool');
    } finally {
      setRunning(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground p-6">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading MCP Server...
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-6xl pb-10">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Plug className="w-5 h-5 text-violet-500" /> MCP Server
          </h1>
          <p className="text-xs text-muted-foreground mt-1">
            Connect Claude Desktop, Cursor, Antigravity, or custom AI agents directly to your workspace via Model Context Protocol.
          </p>
        </div>
        {!failed && (
          <span
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border',
              moduleEnabled
                ? 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20'
                : 'bg-amber-500/10 text-amber-500 border-amber-500/20',
            )}
          >
            <span className={cn('w-2 h-2 rounded-full', moduleEnabled ? 'bg-emerald-500' : 'bg-amber-500')} />
            {moduleEnabled ? 'Module Active' : 'Module Inactive'}
          </span>
        )}
      </div>

      {failed && <InlineErrorState message={`Failed to load MCP Server status: ${reason}`} onRetry={refetch} />}
      {stale && (
        <InlineErrorState
          message={`Could not refresh MCP Server status, so details below are from the last read: ${reason}.`}
          onRetry={refetch}
        />
      )}

      {!failed && !moduleEnabled && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 flex items-center justify-between gap-4 flex-wrap">
          <div>
            <p className="text-sm font-semibold text-foreground">Enable the MCP Server module to activate `/api/v1/mcp`</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Once enabled, external MCP clients and the playground below can query and update your workspace using RBAC-scoped permissions.
            </p>
          </div>
          <button
            type="button"
            onClick={enableModule}
            disabled={enabling}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-50"
          >
            {enabling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Power className="w-3.5 h-3.5" />}
            {enabling ? 'Enabling...' : 'Enable MCP Server'}
          </button>
        </div>
      )}

      {/* Connection Config */}
      <div className="rounded-xl border border-border bg-card p-5 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div>
            <h2 className="text-sm font-semibold">Client Configuration (Streamable HTTP)</h2>
            <p className="text-xs text-muted-foreground">Paste this into Claude Desktop, Cursor, or Antigravity `mcp.json`.</p>
          </div>
          <Link
            href="/tenant/settings/api-keys"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs font-medium hover:bg-accent transition-colors"
          >
            <Key className="w-3.5 h-3.5 text-violet-500" /> Manage API Keys
          </Link>
        </div>

        <div className="flex items-center gap-2">
          <code className="flex-1 px-3 py-2 rounded-lg bg-muted/40 border border-border text-xs font-mono truncate">
            {endpointUrl}
          </code>
          <button
            type="button"
            onClick={() => copyText('url', endpointUrl)}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-border text-xs hover:bg-accent"
          >
            {copiedKey === 'url' ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedKey === 'url' ? 'Copied' : 'Copy URL'}
          </button>
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={() => copyText('cfg', mcpSnippet)}
            className="absolute right-3 top-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-border bg-background text-[11px] hover:bg-accent"
          >
            {copiedKey === 'cfg' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
            {copiedKey === 'cfg' ? 'Copied' : 'Copy JSON'}
          </button>
          <pre className="text-xs font-mono bg-muted/30 border border-border rounded-lg p-3 overflow-x-auto">{mcpSnippet}</pre>
        </div>
      </div>

      {/* Tools + Interactive Playground */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-border bg-card p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-violet-500" />
            <h2 className="text-sm font-semibold">Registered Tools ({tools.length})</h2>
          </div>
          <div className="space-y-2">
            {tools.map((tool) => (
              <button
                key={tool.name}
                type="button"
                onClick={() => pickTool(tool)}
                className={cn(
                  'w-full text-left p-3 rounded-lg border transition-colors',
                  selectedTool === tool.name
                    ? 'border-violet-500/50 bg-violet-500/10'
                    : 'border-border hover:bg-muted/30',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-mono font-semibold text-foreground">{tool.name}</span>
                  <span
                    className={cn(
                      'text-[10px] px-2 py-0.5 rounded-full font-medium',
                      tool.readOnly ? 'bg-emerald-500/10 text-emerald-500' : 'bg-amber-500/10 text-amber-500',
                    )}
                  >
                    {tool.readOnly ? 'read-only' : 'write'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-1">{tool.description}</p>
                {(tool.permission || tool.apiScope) && (
                  <p className="text-[10px] font-mono text-muted-foreground/70 mt-1">
                    {tool.permission ? `perm: ${tool.permission}` : ''}
                    {tool.permission && tool.apiScope ? ' · ' : ''}
                    {tool.apiScope ? `scope: ${tool.apiScope}` : ''}
                  </p>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-5 space-y-3 flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Terminal className="w-4 h-4 text-violet-500" /> Live Playground
            </h2>
            <span className="text-xs font-mono text-violet-400">{selectedTool}</span>
          </div>

          <div>
            <label htmlFor="mcp-json-arguments" className="block text-[11px] font-medium text-muted-foreground mb-1">JSON Arguments</label>
            <textarea id="mcp-json-arguments"
              value={argsText}
              onChange={(e) => setArgsText(e.target.value)}
              rows={5}
              className="w-full px-3 py-2 rounded-lg border border-border bg-muted/30 text-xs font-mono focus:outline-none focus:border-violet-500"
            />
          </div>

          <button
            type="button"
            onClick={runTool}
            disabled={running || failed || !moduleEnabled}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold disabled:opacity-40"
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            {running ? 'Running...' : 'Run Tool via /api/v1/mcp'}
          </button>

          {runError && (
            <pre className="text-xs font-mono text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg p-3 overflow-x-auto whitespace-pre-wrap">
              {runError}
            </pre>
          )}
          {output && (
            <pre className="text-xs font-mono text-emerald-300 bg-emerald-500/5 border border-emerald-500/20 rounded-lg p-3 overflow-x-auto max-h-80 whitespace-pre-wrap">
              {output}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
