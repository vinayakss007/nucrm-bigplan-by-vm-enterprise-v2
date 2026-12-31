/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
'use client';
import { useState } from 'react';
import { EmptyState } from '@/components/shared/empty-state';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/lib/query/client';
import { Plus, Search, Trash2, DollarSign, Clock, Package, Building2, User, Users } from 'lucide-react';
import { confirmThen } from '@/components/ui/confirm-dialog';
import { ListSkeleton } from '@/components/shared/page-skeleton';
import InlineErrorState from '@/components/shared/inline-error-state';
import toast from 'react-hot-toast';
import { fetchJsonOrThrow } from '@/lib/fetch-json';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface Service {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  pricingType: string;
  unitPrice: string | null;
  hourlyRate: string | null;
  monthlyPrice: string | null;
  yearlyPrice: string | null;
  isActive: boolean;
  contactId: string | null;
  companyId: string | null;
  durationMinutes: string | null;
  createdAt: string;
}

interface Contact {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
}

interface Company {
  id: string;
  name: string;
}

const SERVICES_QUERY = ['tenant', 'services'] as const;
const CONTACTS_QUERY = ['tenant', 'contacts', 'for-services'] as const;
const COMPANIES_QUERY = ['tenant', 'companies', 'for-services'] as const;

export default function ServicesPage() {
  const queryClient = useQueryClient();
  const [showModal, setShowModal] = useState(false);
  const [editingService, setEditingService] = useState<Service | null>(null);
  const [showContactModal, setShowContactModal] = useState(false);
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'services' | 'contacts'>('services');
  
  const [form, setForm] = useState({
    name: '',
    description: '',
    category: '',
    pricingType: 'fixed',
    unitPrice: '',
    hourlyRate: '',
    monthlyPrice: '',
    yearlyPrice: '',
    taxRate: '0',
    durationMinutes: '',
    contactId: '',
    companyId: '',
  });

  const [contactForm, setContactForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    jobTitle: '',
  });

  // #1328: reads via TanStack Query (were raw fetch + useEffect).
  const { data: servicesData, isLoading: loading, error: servicesError } = useApiQuery<{ services?: Service[] }>(
    SERVICES_QUERY,
    '/api/tenant/services',
  );
  const services: Service[] = servicesData?.services ?? [];

  const { data: contactsData, error: contactsError } = useApiQuery<{ data?: Contact[] }>(
    CONTACTS_QUERY,
    // The contacts and companies routes cap limit at 200; 500 answered 400 and left both pickers empty.
    '/api/tenant/contacts?limit=200',
  );
  const contacts: Contact[] = contactsData?.data ?? [];

  const { data: companiesData, error: companiesError } = useApiQuery<{ data?: Company[] }>(
    COMPANIES_QUERY,
    '/api/tenant/companies?limit=200',
  );
  const companies: Company[] = companiesData?.data ?? [];

  const reloadServices = () => queryClient.invalidateQueries({ queryKey: SERVICES_QUERY });
  const reloadContacts = () => queryClient.invalidateQueries({ queryKey: CONTACTS_QUERY });

  const saveService = useMutation({
    mutationFn: async () => {
      const url = editingService
        ? `/api/tenant/services/${editingService.id}`
        : '/api/tenant/services';
      const method = editingService ? 'PATCH' : 'POST';
      // #3408: a refused save throws with the server's message to onError.
      await fetchJsonOrThrow(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form, hourly_rate: form.hourlyRate, monthly_rate: form.monthlyPrice, yearly_rate: form.yearlyPrice, is_active: true,
          contactId: form.contactId || null,
          companyId: form.companyId || null,
        }),
      });
    },
    onSuccess: () => {
      toast.success(editingService ? 'Service updated successfully' : 'Service created successfully');
      setShowModal(false);
      resetForm();
      reloadServices();
    },
    onError: (error: Error) => toast.error(error.message || 'Failed to save service'),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    saveService.mutate();
  };

  const createContact = useMutation({
    mutationFn: async () => {
      // #3408: a refused create can no longer be read as a successful link.
      const contactData = await fetchJsonOrThrow<{ contact?: { id?: string; data?: { id?: string } } }>('/api/tenant/contacts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...contactForm,
          jobTitle: contactForm.jobTitle || null,
        }),
      });
      const newContactId = contactData.contact?.id || contactData.contact?.data?.id;
      if (newContactId && selectedServiceId) {
        // #3408: a refused link throws, so onSuccess cannot claim it worked.
        await fetchJsonOrThrow(`/api/tenant/services/${selectedServiceId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contactId: newContactId }),
        });
      }
    },
    onSuccess: () => {
      toast.success('Contact created and linked to service');
      setShowContactModal(false);
      setContactForm({ firstName: '', lastName: '', email: '', phone: '', jobTitle: '' });
      reloadServices();
      reloadContacts();
    },
    onError: (error: Error) => toast.error(error.message || 'Failed to create contact'),
  });

  const handleCreateContact = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedServiceId) return;
    createContact.mutate();
  };

  const setServiceContact = useMutation({
    mutationFn: async ({ serviceId, contactId }: { serviceId: string; contactId: string | null }) => {
      // #3408: a refused assignment can no longer invalidate as if it landed.
      await fetchJsonOrThrow(`/api/tenant/services/${serviceId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contactId }),
      });
    },
    onSuccess: () => reloadServices(),
  });

  const unlinkContact = (serviceId: string) => {
    setServiceContact.mutate(
      { serviceId, contactId: null },
      {
        onSuccess: () => toast.success('Contact unlinked'),
        onError: () => toast.error('Failed to unlink contact'),
      },
    );
  };

  const resetForm = () => {
    setForm({
      name: '',
      description: '',
      category: '',
      pricingType: 'fixed',
      unitPrice: '',
      hourlyRate: '',
      monthlyPrice: '',
      yearlyPrice: '',
      taxRate: '0',
      durationMinutes: '',
      contactId: '',
      companyId: '',
    });
    setEditingService(null);
  };

  const openEditModal = (service: Service) => {
    setEditingService(service);
    setForm({
      name: service.name || '',
      description: service.description || '',
      category: service.category || '',
      pricingType: service.pricingType || 'fixed',
      unitPrice: service.unitPrice || '',
      hourlyRate: service.hourlyRate || '',
      monthlyPrice: service.monthlyPrice || '',
      yearlyPrice: service.yearlyPrice || '',
      taxRate: '0',
      durationMinutes: '',
      contactId: service.contactId || '',
      companyId: service.companyId || '',
    });
    setShowModal(true);
  };

  const openContactModal = (serviceId: string) => {
    setSelectedServiceId(serviceId);
    setShowContactModal(true);
  };

  const toggleActiveMutation = useMutation({
    mutationFn: async (service: Service) => {
      // #3408: a refused toggle can no longer flip the local active badge.
      await fetchJsonOrThrow(`/api/tenant/services/${service.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !service.isActive }),
      });
      return service;
    },
    onSuccess: (service) => {
      toast.success(service.isActive ? 'Service deactivated' : 'Service activated');
      reloadServices();
    },
    onError: () => toast.error('Failed to update service'),
  });

  const toggleActive = (service: Service) => toggleActiveMutation.mutate(service);

  const removeService = useMutation({
    mutationFn: async (service: Service) => {
      // #3408: a refused delete can no longer toast success.
      await fetchJsonOrThrow(`/api/tenant/services/${service.id}`, { method: 'DELETE' });
    },
    onSuccess: () => { toast.success('Service deleted'); reloadServices(); },
    onError: () => toast.error('Failed to delete service'),
  });

  const deleteService = async (service: Service) => {
    await confirmThen(`Delete service "${service.name}"?`, async () => {
      removeService.mutate(service);
    });
  };

  const filteredServices = services.filter(s => s.name.toLowerCase().includes(search.toLowerCase()));

  const getContactName = (contactId: string | null) => {
    if (!contactId) return null;
    const contact = contacts.find(c => c.id === contactId);
    if (!contact) return null;
    return `${contact.firstName} ${contact.lastName}`.trim();
  };

  const getCompanyName = (companyId: string | null) => {
    if (!companyId) return null;
    const company = companies.find(c => c.id === companyId);
    return company?.name || null;
  };

  // Get services that have contacts linked
  const servicesWithContacts = services.filter(s => s.contactId);

  return (
    <div className="space-y-4 sm:space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-bold">Services</h1>
          <p className="text-xs sm:text-sm text-muted-foreground">Manage your service offerings</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex bg-muted rounded-lg p-1 text-xs">
            <button
              onClick={() => setActiveTab('services')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors ${activeTab === 'services' ? 'bg-card shadow-sm' : 'text-muted-foreground'}`}
            >
              Services
            </button>
            <button
              onClick={() => setActiveTab('contacts')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors ${activeTab === 'contacts' ? 'bg-card shadow-sm' : 'text-muted-foreground'}`}
            >
              Contacts ({servicesWithContacts.length})
            </button>
          </div>
        </div>
      </div>

        {activeTab === 'services' && (
          <>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <input aria-label="Search services" type="text" placeholder="Search services..." value={search} onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-border rounded-lg bg-card text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/40" />
            </div>

            {loading ? <ListSkeleton /> : filteredServices.length === 0 ? (
              servicesError
                ? <InlineErrorState message={`Failed to load services: ${servicesError.message}`} onRetry={reloadServices} />
                : search ? <EmptyState type="search" title="No services match your search" description="Try a different name." actionLabel="Clear search" onAction={() => setSearch('')} />
                : <EmptyState icon={Package} title="No services found" description="Create your first service to sell it or link it to contacts." actionLabel="Create service" onAction={() => { resetForm(); setShowModal(true); }} />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {filteredServices.map((service) => (
                  <div key={service.id} className={`admin-card p-4 ${!service.isActive ? 'opacity-60' : ''}`}>
                    <div className="flex items-start justify-between mb-3">
                      <div className="min-w-0 flex-1">
                        <h3 className="font-semibold text-sm truncate">{service.name}</h3>
                        <p className="text-xs text-muted-foreground capitalize">{service.category || 'Uncategorized'}</p>
                      </div>
                      <span className={`px-2 py-1 text-[11px] rounded-full font-medium shrink-0 ml-2 ${service.isActive ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'}`}>
                        {service.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground mb-3 line-clamp-2">{service.description || 'No description'}</p>
                    <div className="flex items-center gap-3 text-xs text-muted-foreground mb-3">
                      <span className="flex items-center gap-1"><DollarSign className="w-3 h-3 shrink-0" /> {service.pricingType}</span>
                      {service.durationMinutes && <span className="flex items-center gap-1"><Clock className="w-3 h-3 shrink-0" /> {service.durationMinutes}min</span>}
                    </div>
                    {(service.contactId || service.companyId) && (
                      <div className="text-xs text-muted-foreground mb-3 flex flex-wrap gap-2">
                        {service.contactId && (
                          <span className="flex items-center gap-1"><User className="w-3 h-3 shrink-0" /> <span className="truncate">{getContactName(service.contactId)}</span></span>
                        )}
                        {service.companyId && (
                          <span className="flex items-center gap-1"><Building2 className="w-3 h-3 shrink-0" /> <span className="truncate">{getCompanyName(service.companyId)}</span></span>
                        )}
                      </div>
                    )}
                    <div className="mt-3 pt-3 border-t border-border flex gap-2">
                      <button onClick={() => openEditModal(service)} className="flex-1 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-accent">
                        Edit
                      </button>
                      <button onClick={() => toggleActive(service)} className="flex-1 px-3 py-1.5 text-xs border border-border rounded-lg hover:bg-accent">
                        {service.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                      <button onClick={() => deleteService(service)} aria-label={`Delete service ${service.name}`} className="px-3 py-1.5 text-xs border border-red-200 dark:border-red-800 text-red-600 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/20">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            
            <button onClick={() => { resetForm(); setShowModal(true); }} className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 flex items-center gap-2 px-4 py-3 bg-violet-600 text-white rounded-full shadow-lg hover:bg-violet-700 text-sm z-40">
              <Plus className="w-4 h-4" /> <span className="hidden sm:inline">Add Service</span><span className="sm:hidden">Add</span>
            </button>
          </>
        )}

        {activeTab === 'contacts' && (
          <div className="admin-card">
            <div className="p-4 border-b border-border">
              <h2 className="font-semibold text-sm">Contacts linked to Services</h2>
              <p className="text-xs text-muted-foreground">View and manage contacts linked to your services</p>
            </div>
            {servicesWithContacts.length === 0 ? (
              <div className="p-6 sm:p-8 text-center text-muted-foreground">
                <Users className="w-12 h-12 mx-auto mb-4 opacity-30" />
                <p className="text-sm">{servicesError ? <span role="alert" className="text-red-600 dark:text-red-400">Failed to load services: {servicesError.message}. "No contacts linked to services yet" would mean none are; this message means the request did not succeed. <button onClick={reloadServices} className="underline">Try again</button></span> : 'No contacts linked to services yet'}</p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {servicesWithContacts.map(service => {
                  const contact = contacts.find(c => c.id === service.contactId);
                  return (
                    <div key={service.id} className="p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-full bg-violet-100 dark:bg-violet-900/30 flex items-center justify-center shrink-0">
                          <User className="w-4 h-4 text-violet-600" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-sm truncate">{contact?.firstName} {contact?.lastName}</p>
                          <p className="text-xs text-muted-foreground truncate">
                            {contact?.email || contact?.phone || 'No contact info'}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 sm:gap-3 pl-12 sm:pl-0">
                        <span className="text-xs text-muted-foreground">Linked to: <span className="font-medium">{service.name}</span></span>
                        <button 
                          onClick={() => unlinkContact(service.id)}
                          className="text-xs text-red-500 hover:text-red-600 shrink-0"
                        >
                          Unlink
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

      {/* Service Modal */}
      <Dialog open={showModal} onOpenChange={(open) => { if (!open) { setShowModal(false); resetForm(); } }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto p-0 gap-0">
            <DialogHeader className="p-4 border-b">
              <DialogTitle className="text-lg">{editingService ? 'Edit Service' : 'Add New Service'}</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSubmit} className="p-4 space-y-4">
              <div>
                <label htmlFor="svc-name" className="block text-sm font-medium mb-1">Service Name *</label>
                <input id="svc-name" type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required
                  className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
              </div>
              <div>
                <label htmlFor="svc-description" className="block text-sm font-medium mb-1">Description</label>
                <textarea id="svc-description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={3}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="svc-category" className="block text-sm font-medium mb-1">Category</label>
                  <input id="svc-category" type="text" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                </div>
                <div>
                  <label htmlFor="svc-pricing-type" className="block text-sm font-medium mb-1">Pricing Type</label>
                  <select id="svc-pricing-type" value={form.pricingType} onChange={(e) => setForm({ ...form, pricingType: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-transparent">
                    <option value="fixed">Fixed Price</option>
                    <option value="hourly">Hourly Rate</option>
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {form.pricingType === 'fixed' && (
                  <div>
                    <label htmlFor="svc-unit-price" className="block text-sm font-medium mb-1">Unit Price</label>
                    <input id="svc-unit-price" type="number" min="0" step="0.01" value={form.unitPrice} onChange={(e) => setForm({ ...form, unitPrice: e.target.value })}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                  </div>
                )}
                {form.pricingType === 'hourly' && (
                  <div>
                    <label htmlFor="svc-hourly-rate" className="block text-sm font-medium mb-1">Hourly Rate</label>
                    <input id="svc-hourly-rate" type="number" min="0" step="0.01" value={form.hourlyRate} onChange={(e) => setForm({ ...form, hourlyRate: e.target.value })}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                  </div>
                )}
                {form.pricingType === 'monthly' && (
                  <div>
                    <label htmlFor="svc-monthly-price" className="block text-sm font-medium mb-1">Monthly Price</label>
                    <input id="svc-monthly-price" type="number" min="0" step="0.01" value={form.monthlyPrice} onChange={(e) => setForm({ ...form, monthlyPrice: e.target.value })}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                  </div>
                )}
                {form.pricingType === 'yearly' && (
                  <div>
                    <label htmlFor="svc-yearly-price" className="block text-sm font-medium mb-1">Yearly Price</label>
                    <input id="svc-yearly-price" type="number" min="0" step="0.01" value={form.yearlyPrice} onChange={(e) => setForm({ ...form, yearlyPrice: e.target.value })}
                      className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="svc-duration" className="block text-sm font-medium mb-1">Duration (minutes)</label>
                  <input id="svc-duration" type="number" min="0" value={form.durationMinutes} onChange={(e) => setForm({ ...form, durationMinutes: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                </div>
                <div>
                  <label htmlFor="svc-tax-rate" className="block text-sm font-medium mb-1">Tax Rate (%)</label>
                  <input id="svc-tax-rate" type="number" min="0" step="0.01" value={form.taxRate} onChange={(e) => setForm({ ...form, taxRate: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="svc-contact" className="block text-sm font-medium mb-1">Link to Contact (Optional)</label>
                  <div className="flex gap-2">
                    <select id="svc-contact" value={form.contactId} onChange={(e) => setForm({ ...form, contactId: e.target.value })}
                      className="flex-1 px-3 py-2 border border-border rounded-lg bg-transparent">
                      <option value="">{contactsError ? `Contacts could not be loaded (${contactsError.message})` : 'No contact'}</option>
                      {contacts.map(c => (
                        <option key={c.id} value={c.id}>{c.firstName} {c.lastName}</option>
                      ))}
                    </select>
                    <button type="button" onClick={() => openContactModal(editingService?.id || '')} aria-label="Add contact to service" className="px-3 py-2 border border-border rounded-lg hover:bg-accent">
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <div>
                  <label htmlFor="svc-company" className="block text-sm font-medium mb-1">Link to Company</label>
                  <select id="svc-company" value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-transparent">
                    <option value="">{companiesError ? `Companies could not be loaded (${companiesError.message})` : 'No company'}</option>
                    {companies.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex gap-2 pt-4">
                <button type="button" onClick={() => { setShowModal(false); resetForm(); }} className="flex-1 px-4 py-2 border border-border rounded-lg hover:bg-accent">
                  Cancel
                </button>
                <button type="submit" className="flex-1 px-4 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700">
                  {editingService ? 'Update' : 'Create'} Service
                </button>
              </div>
            </form>
        </DialogContent>
      </Dialog>

      {/* Create Contact Modal */}
      <Dialog open={showContactModal} onOpenChange={(open) => { if (!open) setShowContactModal(false); }}>
        <DialogContent className="max-w-md p-0 gap-0">
            <DialogHeader className="p-4 border-b">
              <DialogTitle className="text-lg">Create New Contact</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleCreateContact} className="p-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="svc-contact-first-name" className="block text-sm font-medium mb-1">First Name *</label>
                  <input id="svc-contact-first-name" autoComplete="given-name" type="text" value={contactForm.firstName} onChange={(e) => setContactForm({ ...contactForm, firstName: e.target.value })} required
                    className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                </div>
                <div>
                  <label htmlFor="svc-contact-last-name" className="block text-sm font-medium mb-1">Last Name</label>
                  <input id="svc-contact-last-name" autoComplete="family-name" type="text" value={contactForm.lastName} onChange={(e) => setContactForm({ ...contactForm, lastName: e.target.value })}
                    className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
                </div>
              </div>
              <div>
                <label htmlFor="svc-contact-email" className="block text-sm font-medium mb-1">Email</label>
                <input id="svc-contact-email" autoComplete="email" type="email" value={contactForm.email} onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
              </div>
              <div>
                <label htmlFor="svc-contact-phone" className="block text-sm font-medium mb-1">Phone</label>
                <input id="svc-contact-phone" autoComplete="tel" type="tel" value={contactForm.phone} onChange={(e) => setContactForm({ ...contactForm, phone: e.target.value })}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
              </div>
              <div>
                <label htmlFor="svc-contact-job-title" className="block text-sm font-medium mb-1">Job Title</label>
                <input id="svc-contact-job-title" autoComplete="organization-title" type="text" value={contactForm.jobTitle} onChange={(e) => setContactForm({ ...contactForm, jobTitle: e.target.value })}
                  className="w-full px-3 py-2 border border-border rounded-lg bg-transparent" />
              </div>
              <div className="flex gap-2 pt-2">
                <button type="button" onClick={() => setShowContactModal(false)} className="flex-1 px-4 py-2 border border-border rounded-lg hover:bg-accent">
                  Cancel
                </button>
                <button type="submit" className="flex-1 px-4 py-2 bg-violet-600 text-white rounded-lg hover:bg-violet-700">
                  Create & Link
                </button>
              </div>
            </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}