/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/shared/empty-state';
import { formatDate } from '@/lib/utils';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import {
  Plus, Search, Trash2, Package, Edit2, ChevronDown,
  FileText, Brain, MessageCircle, LifeBuoy, Users, Home, ShoppingCart, Receipt,
  LayoutDashboard, Target, Briefcase, Calendar, GitBranch, Copy, Send,
  UserPlus, Mail, BarChart, Radio, Filter, Upload, Heart, Rocket,
  Zap, DollarSign, Clock, CheckCircle, AlertTriangle, Shield, Eye, Award,
  Star, AlertCircle, CreditCard, Book, Ticket, TrendingUp, ArrowRight,
} from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { PRODUCT_REGISTRY } from '@/lib/products/registry';
import InlineErrorState from '@/components/shared/inline-error-state';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  FileText, Brain, MessageCircle, LifeBuoy, Users, Home, ShoppingCart, Receipt,
  LayoutDashboard, Target, Briefcase, Calendar, GitBranch, Copy, Send,
  UserPlus, Plus, Mail, BarChart, Radio, Filter, Upload, Heart, Rocket,
  Zap, DollarSign, Clock, CheckCircle, AlertTriangle, Shield, Eye, Award,
  Star, AlertCircle, CreditCard, Book, Ticket, TrendingUp, Package, ArrowRight,
};

interface Product {
  id: string;
  name: string;
  description: string | null;
  sku: string | null;
  base_price: string;
  created_at: string;
  updated_at: string;
}

interface ProductsResponse { data?: Product[] }

const PRODUCTS_QUERY = ['tenant', 'products'] as const;

export default function ProductsPage() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [form, setForm] = useState({ name: '', description: '', sku: '', base_price: '' });

  // #1328: list via TanStack Query (was raw fetch + useEffect).
  const { data, isLoading: loading, error: productsError, refetch: refetchProducts } = useApiQuery<ProductsResponse | Product[]>(
    PRODUCTS_QUERY,
    '/api/tenant/products?limit=200',
  );
  const products: Product[] = Array.isArray(data) ? data : data?.data ?? [];

  // #2872: both writes end in `reload()`, which invalidates `['tenant','products']` — the exact
  // key this read lives under — so the ordinary state right after creating, editing or deleting a
  // product is "kept rows + error flag set". TanStack Query hands the page back the `data` it
  // already had when that refresh is refused, and the branch below asked only whether
  // `productsError` was set. Two lies follow: a catalog the last read said was empty, or a search
  // term that excluded every kept row, printed "Failed to load products" — an outage over a read
  // that answered, replacing the honest sentence and the kept rows' footer tally with it — while a
  // search that still matched showed the table with no hint that the save or delete just attempted
  // had not been re-read. The search box filters client-side, so no term is part of the key: a
  // kept read is a kept read for every term, and only a read that never answered is an outage.
  const productsFailed = Boolean(productsError) && !data;
  const productsStale = Boolean(productsError) && Boolean(data);
  const productsReason = productsError?.message || 'no response from the server';
  const reload = () => queryClient.invalidateQueries({ queryKey: PRODUCTS_QUERY });

  const resetForm = () => {
    setForm({ name: '', description: '', sku: '', base_price: '' });
    setEditingProduct(null);
  };

  const openEditModal = (product: Product) => {
    setEditingProduct(product);
    setForm({
      name: product.name,
      description: product.description || '',
      sku: product.sku || '',
      base_price: product.base_price || '0',
    });
    setShowModal(true);
  };

  const saveProduct = useMutation({
    mutationFn: async () => {
      const url = editingProduct
        ? `/api/tenant/products/${editingProduct.id}`
        : '/api/tenant/products';
      const method = editingProduct ? 'PATCH' : 'POST';
      await fetchJsonOrThrow(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          description: form.description || null,
          sku: form.sku || null,
          base_price: parseFloat(form.base_price) || 0,
        }),
      });
    },
    onSuccess: () => {
      toast.success(editingProduct ? 'Product updated' : 'Product created');
      setShowModal(false);
      resetForm();
      reload();
    },
    onError: (error: Error) => toast.error(error.message || 'Failed to save product'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    saveProduct.mutate();
  };

  const removeProduct = useMutation({
    mutationFn: async (product: Product) => {
      await fetchJsonOrThrow(`/api/tenant/products/${product.id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Product deleted'); reload(); },
    onError: (e: Error) => toast.error(e.message || 'Failed to delete product'),
  });

  const deleteProduct = async (product: Product) => {
    await confirmThen(`Delete product "${product.name}"?`, async () => {
      removeProduct.mutate(product);
    });
  };

  const filtered = products.filter(p =>
    p.name.toLowerCase().includes(search.toLowerCase()) ||
    (p.sku && p.sku.toLowerCase().includes(search.toLowerCase())) ||
    (p.description && p.description.toLowerCase().includes(search.toLowerCase()))
  );

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      <PageHeader icon={Package} title="Products" description="Manage your product catalog"
        actions={<>
          <button
            onClick={() => { resetForm(); setShowModal(true); }}
            className="flex items-center gap-2 px-3 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700 text-xs sm:text-sm shrink-0"
          >
            <Plus className="w-4 h-4" /> <span className="hidden sm:inline">Add Product</span><span className="sm:hidden">Add</span>
          </button>
        </>}
      />

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input aria-label="Search products by name, SKU, or description"
          type="text"
          placeholder="Search products by name, SKU, or description..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full pl-10 pr-4 py-2 border border-border rounded-lg bg-card text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40"
        />
      </div>

      {/* Kept rows, refused refresh: the catalog stays, and says what it may not show. */}
      {productsStale && (
        <InlineErrorState
          message={`Could not refresh, so the catalog below is the last read: ${productsReason}. A product you just created, edited or deleted is still listed the way it was.`}
          onRetry={refetchProducts}
        />
      )}

      {loading ? (
        <div className="text-center py-12 text-muted-foreground">Loading...</div>
      ) : filtered.length === 0 ? (
        productsFailed
          ? <InlineErrorState message={`Failed to load products: ${productsReason}`} onRetry={refetchProducts} />
          : search
            ? <EmptyState type="search" title="No products match your search" description="Try a different name, SKU or description." actionLabel="Clear search" onAction={() => setSearch('')} />
            : <EmptyState icon={Package} title="No products yet. Add your first product!" description="Products you add can be used on quotes, orders and invoices." actionLabel="Add product" onAction={() => { resetForm(); setShowModal(true); }} />
      ) : (
        <div className="admin-card overflow-hidden">
          <div className="overflow-x-auto -mx-4 px-4 sm:-mx-0 sm:px-0">
            <table className="w-full min-w-[600px]">
              <thead className="border-b border-border bg-muted/30">
                <tr>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Product</th>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider hidden sm:table-cell">SKU</th>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Price</th>
                  <th className="px-4 py-3 text-left text-[11px] font-bold text-muted-foreground uppercase tracking-wider hidden md:table-cell">Created</th>
                  <th className="px-4 py-3 text-right text-[11px] font-bold text-muted-foreground uppercase tracking-wider">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((product) => (
                  <tr key={product.id} className="hover:bg-accent/30 transition-colors">
                    <td className="px-4 py-3">
                      <p className="font-medium text-sm">{product.name}</p>
                      {product.description && (
                        <p className="text-xs text-muted-foreground line-clamp-1 mt-0.5">{product.description}</p>
                      )}
                    </td>
                    <td className="px-4 py-3 hidden sm:table-cell">
                      <span className="text-xs font-mono text-muted-foreground">{product.sku || '—'}</span>
                    </td>
                    <td className="px-4 py-3 text-sm font-semibold">${parseFloat(product.base_price || '0').toFixed(2)}</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground hidden md:table-cell">
                      {product.created_at ? formatDate(product.created_at) : '—'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          onClick={() => openEditModal(product)}
                          className="p-1.5 hover:bg-accent rounded transition-colors text-muted-foreground hover:text-foreground"
                          title="Edit"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteProduct(product)}
                          className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-transparent hover:border-red-200 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors text-muted-foreground hover:text-red-600 ml-2"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filtered.length > 0 && (
            <div className="px-4 py-2 border-t border-border bg-muted/10">
              <p className="text-xs text-muted-foreground">
                {filtered.length} product{filtered.length !== 1 ? 's' : ''}
                {search && ` matching "${search}"`}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Industry Templates */}
      {!search && (
        <details className="group">
          <summary className="flex items-center gap-2 cursor-pointer text-sm font-semibold text-muted-foreground hover:text-foreground transition-colors select-none">
            <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
            Industry Templates &amp; Product Entry Points
            <span className="text-xs font-normal">({Object.keys(PRODUCT_REGISTRY).length})</span>
          </summary>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mt-3">
            {Object.values(PRODUCT_REGISTRY).map(p => {
              const Icon = ICON_MAP[p.icon] ?? Package;
              return (
                <Link
                  key={p.id}
                  href={`/tenant/products/${p.templateId}`}
                  className="rounded-xl border border-border bg-card p-4 hover:shadow-md hover:border-violet-300 dark:hover:border-violet-700 transition-all group/link"
                >
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-violet-100 dark:bg-violet-950/40 flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-sm group-hover/link:text-violet-600 dark:group-hover/link:text-violet-400 transition-colors">
                        {p.name}
                      </h3>
                      <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{p.description}</p>
                    </div>
                    <ArrowRight className="w-4 h-4 text-muted-foreground group-hover/link:text-violet-600 shrink-0 mt-1 transition-colors" />
                  </div>
                  <div className="mt-2 pt-2 border-t border-border flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="px-1.5 py-0.5 rounded bg-muted">{p.mainPipeline}</span>
                    <span>{p.sidebarItems.length} modules</span>
                  </div>
                </Link>
              );
            })}
          </div>
        </details>
      )}

      <Dialog open={showModal} onOpenChange={(open) => { if (!open) { setShowModal(false); resetForm(); } }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto p-0 gap-0">
            <DialogHeader className="p-4 border-b">
              <DialogTitle className="text-base sm:text-lg">{editingProduct ? 'Edit Product' : 'Add Product'}</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="p-4 space-y-4">
              <div>
                <label htmlFor="prod-product-name" className="block text-sm font-medium mb-1">Product Name *</label>
                <input id="prod-product-name"
                  type="text"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  required
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm"
                  placeholder="e.g. Widget Pro"
                />
              </div>
              <div>
                <label htmlFor="prod-description" className="block text-sm font-medium mb-1">Description</label>
                <textarea id="prod-description"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  rows={3}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm"
                  placeholder="Brief description of the product"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="prod-sku" className="block text-sm font-medium mb-1">SKU</label>
                  <input id="prod-sku"
                    type="text"
                    value={form.sku}
                    onChange={(e) => setForm({ ...form, sku: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm"
                    placeholder="e.g. WDG-PRO-001"
                  />
                </div>
                <div>
                  <label htmlFor="prod-base-price" className="block text-sm font-medium mb-1">Base Price ($)</label>
                  <input id="prod-base-price"
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.base_price}
                    onChange={(e) => setForm({ ...form, base_price: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-card text-sm"
                    placeholder="0.00"
                  />
                </div>
              </div>
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setShowModal(false); resetForm(); }}
                  className="flex-1 px-4 py-2 border border-border rounded-lg text-sm font-medium hover:bg-accent"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-semibold hover:bg-violet-700"
                >
                  {editingProduct ? 'Update' : 'Create'} Product
                </button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
