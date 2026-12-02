import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAppStore } from '../store';
import { generateId, customerOfDoc, findCustomerByName, MAIN_OFFICE_ID, localDateStr, localDateTimeStr, ENQUIRY_SOURCES, findSimilarCustomers, buildLeadRecord } from '../lib/utils';
import { normalizeIndianPhone } from '../lib/phone';
import { Enquiry, LineItem, Urgency, CustomerTier, Customer } from '../lib/types';
import { Button } from '../components/ui';
import { CustomerSearch } from '../components/CustomerSearch';
import { ProductSelect, BillingNameInput, lineItemProblem } from '../components/ProductSelect';
import { PackingTypeSelect } from '../components/PackingTypeSelect';
import { usePackingTypes } from '../hooks/usePackingTypes';
import { useLineItemProducts } from '../hooks/useLineItemProducts';
import { flashErrorToast } from '../lib/flashToast';

import { ConfirmDialog } from '../components/ConfirmDialog';
import { useContactSyncPrompt } from '../components/ContactSyncPrompt';

const selectCls = "w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\\'http://www.w3.org/2000/svg\\' width=\\'10\\' height=\\'6\\'%3E%3Cpath d=\\'M1 1l4 4 4-4\\' stroke=\\'%23888\\' stroke-width=\\'1.5\\' fill=\\'none\\' stroke-linecap=\\'round\\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px] cursor-pointer focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt";

export function NewEnquiry() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const editId = searchParams.get('id');
  const { data, user, addEnquiry, updateEnquiry, addCustomer, stampName, refreshData, resolvedSignatory } = useAppStore();
  const packingTypeOptions = usePackingTypes();
  const { names: productNames, hintMap: productHintMap, withProduct, withBilling, allowedName } = useLineItemProducts();
  const [isSaving, setIsSaving] = useState(false);
  // Phones only: the "⋯" menu in the bottom bar (holds Save & Create Quote).
  const [phoneMoreOpen, setPhoneMoreOpen] = useState(false);
  const [contactSyncMsg, setContactSyncMsg] = useState<string | null>(null);
  const contactSync = useContactSyncPrompt();
  // "Save as new lead anyway?" — shown on save when a new company looks like
  // an existing customer / lead.
  const [dupConfirm, setDupConfirm] = useState<{ andQuote: boolean } | null>(null);
  useEffect(() => {
    if (!contactSyncMsg) return;
    const t = setTimeout(() => setContactSyncMsg(null), 6000);
    return () => clearTimeout(t);
  }, [contactSyncMsg]);

  // ── Unsaved-changes guard ──
  // `dirty` flips on first edit, clears on a successful save; while dirty,
  // refreshing / closing / leaving the page warns before discarding edits.
  const [dirty, setDirty] = useState(false);
  const markDirty = () => setDirty(d => d || true);
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
  const confirmLeave = () =>
    !dirty || window.confirm('You have unsaved changes. Leave without saving?');


  const [date, setDate] = useState(localDateTimeStr(new Date()));
  const [src, setSrc] = useState('');
  const [custName, setCustName] = useState('');
  // customer_id of the picked customer / lead ('' = not linked yet). The
  // customer is resolved by this id first, then by name (old documents).
  const [customerId, setCustomerId] = useState('');
  const pickedCustomer = customerOfDoc({ cust: custName, customerId }, data.customers);
  const [custEnqDocNo, setCustEnqDocNo] = useState('');
  const [siteId, setSiteId] = useState('');
  const [contactId, setContactId] = useState('');
  const [contact, setContact] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneAnomaly, setPhoneAnomaly] = useState(false);
  // True when the user has typed contact/email/phone manually — suppresses auto-fill
  const [contactManual, setContactManual] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const contactRef = useRef<HTMLDivElement>(null);
  
  
  const [assigned, setAssigned] = useState('Sales Team');
  const [customerTier, setCustomerTier] = useState<CustomerTier | ''>('');
  // Auto-derived from resolvedSignatory for a new enquiry, or hydrated
  // read-only from the saved record when editing — see the effects below.
  // No longer user-editable; kept as plain state (not resolvedSignatory
  // read directly in JSX) so submit/PDF/DOCX/email code downstream is
  // unaffected.
  const [authName, setAuthName] = useState('');
  const [authDesignation, setAuthDesignation] = useState('');
  const [authPhone, setAuthPhone] = useState('');
  const [reqDate, setReqDate] = useState(localDateStr(new Date(Date.now() + 86400000)));
  const [notes, setNotes] = useState('');
  const [managementNotes, setManagementNotes] = useState('');
  
  const [urgency, setUrgency] = useState<Urgency>('Normal');

  const [items, setItems] = useState<LineItem[]>([
    { seq: 1, desc: '', productDetail: '', mat: '', qty: 1, uom: 'pcs', drwg: '', hsn: '', packing: '', packingType: '' }
  ]);
  
  const [enqId, setEnqId] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Hydrate the form ONCE per enquiry. Guards against a background data refresh
  // (e.g. Supabase token refresh on tab focus) re-running this effect and wiping
  // the user's unsaved edits.
  const hydratedKey = useRef<string | null>(null);
  useEffect(() => {
    const key = editId ? `edit:${editId}` : 'new';
    if (hydratedKey.current === key) return;
    if (editId) {
      const e = data.enquiries.find(x => x.id === editId);
      if (e) {
        hydratedKey.current = key;
        setEnqId(e.id);
        setDate(localDateTimeStr(new Date(e.recv)));
        setSrc(e.src);
        setCustName(e.cust); setCustomerId(e.customerId ?? '');
        setCustEnqDocNo(e.custEnqDocNo || '');
        // Every document uses the Main Office; an old extra-site id is
        // dropped here and the auto-fill below picks the Main Office.
        setSiteId(e.siteId === MAIN_OFFICE_ID ? MAIN_OFFICE_ID : '');
        setContactId(e.contactId || '');
        setContact(e.contact || '');
        setEmail(e.email || '');
        setPhone(e.phone || '');
        setContactManual(false);
        setUrgency(e.urg);
        setAssigned(e.assigned || 'Sales Team');
        setCustomerTier(e.customerTier || '');
        // Read-only display of whatever was actually saved on this record —
        // does not re-resolve to the current viewer's signatory, so opening
        // an old enquiry from a different logged-in account doesn't silently
        // rewrite its history.
        setAuthName(e.authorizedPerson?.name || '');
        setAuthDesignation(e.authorizedPerson?.designation || '');
        setAuthPhone(e.authorizedPerson?.phone || '');
        setNotes(e.notes || '');
        setManagementNotes(e.managementNotes || '');
        setItems(e.items);
        
        const c = customerOfDoc(e, data.customers);
        if (c && !e.customerTier) setCustomerTier(c.tier || '');
      }
    } else {
      hydratedKey.current = key;
      setEnqId(generateId('ENQ', data.enquiries.map(e => e.id)));
    }
  }, [editId, data.enquiries, data.customers]);

  // New enquiry only: keep the (locked, read-only) Authorized Signatory
  // fields in sync with the logged-in user's resolved signatory. Separate
  // from the hydrate effect above since resolvedSignatory can settle after
  // mount (data.signatories loading, or — for sales@ — the name+PIN gate
  // completing), and this must pick that up rather than freeze at whatever
  // resolvedSignatory was on the first render.
  useEffect(() => {
    if (editId) return;
    if (resolvedSignatory.status === 'resolved') {
      setAuthName(resolvedSignatory.name);
      setAuthDesignation(resolvedSignatory.designation);
      setAuthPhone(resolvedSignatory.phone);
    } else {
      setAuthName('');
      setAuthDesignation('');
      setAuthPhone('');
    }
  }, [editId, resolvedSignatory]);

  // Handle file uploads
  // Auto-fill effect
  useEffect(() => {
    if (!custName) return;
    const customer = pickedCustomer;
    if (!customer) return;

    if (!editId) setCustomerTier(customer.tier || '');

    const sites = customer.sites ?? [];
    if (siteId) {
      const site = sites.find(s => s.id === siteId);
      if (site) {
        const contacts = site.contacts ?? [];
        // 2026-09-11: the "re-resolve contact by id" branch that used to live
        // here (`if (contactId && !contactManual) { ...overwrite contact/
        // email/phone from data.customers... }`) was removed — it was a
        // live-join, not a snapshot. It ran on every render where custName/
        // siteId/contactId change, which includes the hydrate effect above
        // setting them from the saved enquiry's own contactId — so reopening
        // an existing enquiry for edit would silently overwrite the just-
        // hydrated contact/email/phone with whatever the CUSTOMER record
        // currently holds, clobbering the historical snapshot the moment the
        // customer's contact details were ever edited afterward (violates
        // the "snapshot at selection time, never rewrite saved records"
        // rule). It was also fully redundant for the interactive case — the
        // contact-picker dropdown below already sets contact/email/phone
        // directly on click, same as the "auto-pick primary contact" branch
        // below already does when setting contactId for the first time.
        if (!editId && !contactId && !contactManual) {
          const pc = (contacts as any[]).find((ct: any) => ct.isPrimary)
            || (contacts as any[]).find((ct: any) => ct.email || ct.phone || ct.name)
            || contacts[0];
          if (pc && (pc.name || pc.email || pc.phone)) {
            setContactId(pc.id); setContact(pc.name || ''); setEmail(pc.email || ''); setPhone(pc.phone || '');
          }
        }
      }
    } else {
      // Main Office is the only site — pick it automatically.
      if (sites.length) setSiteId(sites[0].id);
    }
  }, [custName, siteId, contactId, contactManual, data.customers]);

  // New company = a typed name that is neither a customer nor a lead (trimmed,
  // case-insensitive). Saving a NEW enquiry for it creates a Lead; possible
  // duplicates (name / mobile / email) are shown first with [Use this].
  const isNewCompany = !editId && !!custName.trim() && !findCustomerByName(custName, data.customers);
  const similarCustomers = useMemo(
    () => isNewCompany ? findSimilarCustomers({ name: custName, phones: [phone], emails: [email] }, data.customers) : [],
    [isNewCompany, custName, phone, email, data.customers],
  );
  // [Use this] — switch to the existing record, keeping what was typed.
  const pickExistingCustomer = (c: Customer) => {
    setCustName(c.name); setCustomerId(c.id); setSiteId(''); setContactId('');
    setCustomerTier(c.tier || '');
    setErrors(prev => ({ ...prev, custName: '' }));
    markDirty();
  };

  const updateItem = (index: number, field: keyof LineItem, value: any) => {
    const newItems = [...items];
    newItems[index] = { ...newItems[index], [field]: value };
    setItems(newItems);
  };

  const addItem = () => {
    setItems([...items, { seq: items.length + 1, desc: '', productDetail: '', mat: '', qty: 1, uom: 'pcs', drwg: '', hsn: '', packing: '', packingType: '' }]);
  };

  const removeItem = (idx: number) => setItems(prev => prev.filter((_, i) => i !== idx).map((it, i) => ({ ...it, seq: i + 1 })));

  const handleSave = async (andQuote = false, dupOk = false) => {
    const newErrors: Record<string, string> = {};
    if (!src) newErrors.src = 'Source is required';
    if (!custName) newErrors.custName = 'Customer is required';
    
    // Validate line items — first problem row: no / off-list product, or qty ≤ 0.
    // 2026-11-19: Product Name must be a product-list name (or an old saved one).
    const itemProblem = lineItemProblem(items, productNames, { checkQty: true, allowedName });
    if (itemProblem) {
      newErrors.items = itemProblem.message;
      newErrors.itemsRow = String(itemProblem.row);
      newErrors.itemsField = itemProblem.field;
      if (itemProblem.field === 'product') flashErrorToast(itemProblem.message);
    }

    setErrors(newErrors);

    if (Object.keys(newErrors).length > 0) {
      return;
    }

    // New company that looks like an existing customer / lead → ask first.
    if (isNewCompany && similarCustomers.length > 0 && !dupOk) { setDupConfirm({ andQuote }); return; }

    setIsSaving(true);
    
    try {
      // Store exact date as iso string for age calculation
      const isoDate = new Date(date).toISOString();

      // Link by customer_id (also fills it on an old enquiry saved again).
      // New enquiry for a company that is neither a customer nor a lead →
      // first create a LEAD (never a Customer Master record) so its id can be
      // saved on the enquiry. Editing an existing enquiry never creates anything.
      let linkedCustomerId = pickedCustomer?.id;
      if (!editId && !linkedCustomerId) {
        linkedCustomerId = (await addCustomer({
          ...buildLeadRecord(custName, data.customers, { name: contact, phone: normalizeIndianPhone(phone).value, email },
            { source: src, enquiryId: enqId, productInterest: items[0]?.desc }),
          createdBy: user?.email ?? undefined,
          createdDate: new Date().toISOString(),
        })).id;
      }

      const enqData: Enquiry = {
        customerId: linkedCustomerId,
        id: enqId,
// ... rest of lines

        recv: isoDate,
        src,
        cust: custName,
        custEnqDocNo,
        siteId,
        contactId,
        contact,
        email,
        phone: normalizeIndianPhone(phone).value,
        urg: urgency,
        status: editId ? (data.enquiries.find(x => x.id === editId)?.status || 'New') : 'New',
        assigned,
        doer: editId ? (data.enquiries.find(x => x.id === editId)?.doer) : stampName(),
        created_by: editId ? (data.enquiries.find(x => x.id === editId)?.created_by ?? null) : (user?.email ?? null),
        notes,
        managementNotes: managementNotes.trim() || undefined,
        ...(authName ? { authorizedPerson: { name: authName, designation: authDesignation, phone: authPhone } } : {}),
        ...(customerTier ? { customerTier } : {}),
        ageH: editId ? (data.enquiries.find(x => x.id === editId)?.ageH || 0) : 0,
        qRef: editId ? (data.enquiries.find(x => x.id === editId)?.qRef || null) : null,
        items,
      };

      if (editId) {
        await updateEnquiry(editId, enqData);
      } else {
        await addEnquiry(enqData);
      }

      setDirty(false);   // persisted — no longer unsaved
      await refreshData();

      // Contact sync — silent for a lead; for a customer it asks first
      // ("Add contact …? [Add] [Skip]") and waits for the answer.
      let contactFull = false;
      try {
        const fullMsg = await contactSync.run(custName, contact, phone, email, `Enquiry ${enqId}`, { customerId: pickedCustomer?.id });
        if (fullMsg) { setContactSyncMsg(fullMsg); contactFull = true; }
      } catch (e) { console.error('Contact sync failed:', e); }

      if (andQuote) navigate(`/quotes/new?enqRef=${enqId}`);
      else if (contactFull) setTimeout(() => navigate('/enquiries'), 4000);
      else navigate('/enquiries');
    } catch (error: any) {
      console.error("Failed to save enquiry:", error);
      setErrors({ global: 'Failed to save enquiry: ' + (error?.message || 'Unknown error') });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="flex flex-col h-full animate-in fade-in duration-300">
      <div className="pt-5 px-6 max-md:px-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-mono text-[9px] font-bold tracking-[3px] uppercase text-red-mrt mb-1">Enquiry Module</div>
            <h1 className="font-serif text-2xl text-blk tracking-tight leading-tight">{editId ? 'Edit' : 'Log'} <em className="italic text-red-mrt">{editId ? 'Enquiry' : 'New Enquiry'}</em></h1>
            <p className="text-xs text-g500 mt-1 font-light">{editId ? `Updating record ${editId}` : 'Capture all requirements with individual line items.'}</p>
          </div>
          <Button variant="secondary" onClick={() => { if (confirmLeave()) navigate('/enquiries'); }}>Back</Button>
        </div>
      </div>

      {/* Phones (max-md): one column, 16px gutters, readable labels, 16px / 44px inputs, line items as cards. */}
      <div className="px-6 pb-7 pt-[14px] flex-1 overflow-y-auto max-md:px-4 phone-readable phone-inputs max-md:[&_.grid:not(.phone-keep-cols)]:grid-cols-1 max-md:[&_.col-span-2]:col-span-1" onChange={markDirty}>
        <div className="bg-blk p-[9px_14px] rounded-[3px] inline-flex items-center gap-[12px] mb-[18px] max-md:flex-wrap max-md:gap-y-0.5">
          <div className="font-mono text-[8px] font-bold tracking-[2px] uppercase text-white/30">Auto ENQ No.</div>
          <div className="font-mono text-[14px] font-bold text-white">{enqId}</div>
          <div className="font-mono text-[9px] text-white/20">{editId ? 'Existing Record' : 'Generated on save'}</div>
        </div>

        <div className="grid grid-cols-[1fr_340px] gap-[14px] items-start">
          <div className="flex flex-col gap-[14px]">
            <div className="bg-white border border-g200 p-[18px_20px]">
              <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200">Receipt Information</div>
              <div className="grid grid-cols-2 gap-[12px]">
                <div>
                  <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Date & Time Received <span className="text-red-mrt">*</span></label>
                  <input type="datetime-local" value={date} onChange={e => setDate(e.target.value)} className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Cust. Enquiry Doc No.</label>
                  <input type="text" placeholder="Ref/2024/01..." value={custEnqDocNo} onChange={e => setCustEnqDocNo(e.target.value)} className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Source <span className="text-red-mrt">*</span></label>
                  <select value={src} onChange={e => { setSrc(e.target.value); setErrors(prev => ({...prev, src: ''})); }} onFocus={() => setContactOpen(false)} className={`w-full font-sans text-[13px] text-blk bg-white border ${errors.src ? 'border-red-mrt focus:ring-red-lt' : 'border-g300 focus:border-red-mrt focus:ring-red-lt'} rounded-[3px] p-[8px_10px] outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' stroke=\'%23888\' stroke-width=\'1.5\' fill=\'none\' stroke-linecap=\'round\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px] cursor-pointer focus:ring-[3px]`}>
                    <option value="">Select...</option>
                    {ENQUIRY_SOURCES.map(s => <option key={s}>{s}</option>)}
                  </select>
                  {errors.src && <div className="text-red-mrt text-[10px] mt-1 font-medium">{errors.src}</div>}
                </div>
              </div>
            </div>

            <div className="bg-white border border-g200 p-[18px_20px]">
              <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200">Customer & Contact</div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Customer <span className="text-red-mrt">*</span></label>
                  <CustomerSearch
                    customers={data.customers}
                    value={custName}
                    onChange={(name, picked) => { setCustName(name); setCustomerId(picked?.id ?? ''); setSiteId(''); setContactId(''); setContact(''); setEmail(''); setPhone(''); setContactManual(false); setErrors({...errors, custName: ''}); const _cust = picked; setCustomerTier(_cust?.tier || ''); }}
                    error={!!errors.custName}
                    onCreateNew={editId ? undefined : name => { setCustName(name); setCustomerId(''); setSiteId(''); setContactId(''); setCustomerTier(''); setErrors({ ...errors, custName: '' }); markDirty(); }}
                  />
                  {isNewCompany && (
                    <div className="mt-1 text-[10px] font-medium text-lead-text">New company — will be saved as a Lead</div>
                  )}
                  {errors.custName && <div className="text-red-mrt text-[10px] mt-1 font-medium">{errors.custName}</div>}
                </div>
                {/* No Unit picker — every enquiry uses the customer's Main Office. */}
                {(() => {
                  const canEditTier = ['mis@himalayaterpene.com', 'shishir@himalayaterpene.com'].includes((user?.email ?? '').toLowerCase());
                  return (
                    <div>
                      <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">
                        Customer Tier
                        {!canEditTier && <span className="ml-1 text-g400 font-normal normal-case text-[10px]">(view only)</span>}
                      </label>
                      <select
                        title="Customer Tier"
                        value={customerTier}
                        disabled={!canEditTier}
                        onChange={e => setCustomerTier(e.target.value as CustomerTier | '')}
                        className={`w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none appearance-none bg-[url('data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'10\' height=\'6\'%3E%3Cpath d=\'M1 1l4 4 4-4\' stroke=\'%23888\' stroke-width=\'1.5\' fill=\'none\' stroke-linecap=\'round\'/%3E%3C/svg%3E')] bg-no-repeat bg-[right_9px_center] pr-[26px] cursor-pointer focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:opacity-60 disabled:cursor-not-allowed`}
                      >
                        <option value="">— No tier —</option>
                        <option>New</option>
                        <option>Bronze</option>
                        <option>Silver</option>
                        <option>Gold</option>
                      </select>
                    </div>
                  );
                })()}
              </div>
              {similarCustomers.length > 0 && (
                <div className="mt-2 space-y-1">
                  {similarCustomers.map(s => (
                    <div key={s.customer.id} className="flex items-center justify-between gap-3 text-[11.5px] text-amber-800 bg-amber-50 border border-amber-300 rounded-[3px] px-2.5 py-1.5">
                      <span>{s.message}</span>
                      <button type="button" onClick={() => pickExistingCustomer(s.customer)}
                        className="shrink-0 font-bold text-[10.5px] uppercase tracking-wide text-amber-800 border border-amber-400 rounded-[3px] px-2 py-0.5 bg-white hover:bg-amber-100">
                        Use this
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-3 gap-3 mt-3">
                <div ref={contactRef} className="relative">
                  <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Contact Person</label>
                  {(() => {
                    const siteContacts = ((pickedCustomer?.sites ?? []).find(s => s.id === siteId)?.contacts ?? []) as any[];
                    const filtered = siteContacts.filter(ct => !contact || ct.name.toLowerCase().includes(contact.toLowerCase()));
                    return (
                      <>
                        <input
                          type="text"
                          placeholder={siteId ? 'Type or search contact...' : isNewCompany ? 'Contact person...' : 'Select customer first'}
                          value={contact}
                          disabled={!siteId && !isNewCompany}
                          onChange={e => { setContact(e.target.value); setContactId(''); setContactManual(true); setContactOpen(true); }}
                          onFocus={() => { if (siteId) setContactOpen(true); }}
                          onBlur={() => setTimeout(() => setContactOpen(false), 150)}
                          className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt disabled:bg-g50 disabled:cursor-not-allowed"
                        />
                        {contactOpen && siteContacts.length > 0 && (
                          <div className="absolute z-50 left-0 right-0 top-full mt-0.5 bg-white border border-g200 rounded-[4px] shadow-lg max-h-[160px] overflow-y-auto">
                            {filtered.length === 0 ? (
                              <div className="px-3 py-2 text-[11px] text-g400 italic">No match — name will be saved as typed</div>
                            ) : (
                              filtered.map((ct: any) => (
                                <button
                                  key={ct.id}
                                  type="button"
                                  onMouseDown={() => {
                                    setContactId(ct.id);
                                    setContact(ct.name);
                                    setEmail(ct.email || '');
                                    setPhone(ct.phone || '');
                                    setContactManual(false);
                                    setContactOpen(false);
                                  }}
                                  className="w-full text-left px-3 py-2 text-[12px] hover:bg-g50 flex items-center justify-between gap-2"
                                >
                                  <span className="font-medium text-blk">{ct.name}</span>
                                  {ct.role && <span className="text-[10px] text-g400 font-mono">{ct.role}</span>}
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Phone</label>
                  <input type="tel" placeholder="+91 98XXX XXXXX" value={phone}
                    onChange={e => { setContactManual(true); setPhone(e.target.value); setPhoneAnomaly(false); }}
                    onBlur={() => { if (phone) { const { value, anomaly } = normalizeIndianPhone(phone); setPhone(value); setPhoneAnomaly(anomaly); } }}
                    className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                  {phoneAnomaly && <p className="text-amber-600 text-[11px] mt-1">Doesn't look like a standard Indian mobile number — saved as entered</p>}
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Email</label>
                  <input type="email" placeholder="contact@company.com" value={email} onChange={e => { setContactManual(true); setEmail(e.target.value); }} className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
                </div>
              </div>
              <div className="mt-3">
                <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Notes from Management</label>
                <textarea
                  placeholder="Any notes from management about this customer..."
                  value={managementNotes}
                  onChange={e => setManagementNotes(e.target.value)}
                  className="w-full min-h-[68px] font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-[14px]">
            <div className="bg-white border border-g200 p-[16px_18px]">
              <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200">Urgency Level <span className="text-red-mrt">*</span></div>
              <div className="grid grid-cols-2 gap-2 phone-keep-cols">
                {[
                  { id: 'Hot', color: 'border-red-mrt text-red-mrt', bg: 'bg-red-mrt', hover: 'hover:border-red-mrt hover:bg-red-mrt/5', active: 'border-red-mrt bg-red-mrt/5', label: 'Same day', sla: '4h SLA' },
                  { id: 'Urgent', color: 'border-sP text-sP', bg: 'bg-sP', hover: 'hover:border-sP hover:bg-sP/5', active: 'border-sP bg-sP/5', label: '< 24h', sla: '24h SLA' },
                  { id: 'Normal', color: 'border-sN text-sN', bg: 'bg-sN', hover: 'hover:border-sN hover:bg-sN/5', active: 'border-sN bg-sN/5', label: '< 48h', sla: '48h SLA' },
                  { id: 'Low', color: 'border-sL text-sL', bg: 'bg-sL', hover: 'hover:border-sL hover:bg-sL/5', active: 'border-sL bg-sL/5', label: '< 72h', sla: '72h SLA' },
                ].map(u => {
                  const isActive = urgency === u.id;
                  return (
                    <div key={u.id} className={`border-2 rounded-[5px] p-[9px_6px] text-center cursor-pointer transition-colors select-none ${isActive ? u.active : `border-g200 ${u.hover}`}`} onClick={() => setUrgency(u.id as Urgency)}>
                      <div><span className={`inline-block w-[9px] h-[9px] rounded-full ${u.bg} mb-[4px]`}></span></div>
                      <div className={`text-[12px] font-semibold ${u.color}`}>{u.id}</div>
                      <div className="text-[10px] text-g500 mt-[1px]">{u.label}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-g100 border border-g200 p-[16px_18px] rounded-[3px]">
              <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-g600 mb-[12px] pb-[7px] border-b border-g200">SLA Guidance</div>
              <div className="text-[11.5px] text-g600 leading-[1.8]">
                <div><span className="text-red-mrt font-bold">Hot</span> -- Quote within <strong>4h</strong></div>
                <div><span className="text-sP font-bold">Urgent</span> -- Quote within <strong>24h</strong></div>
                <div><span className="text-sN font-bold">Normal</span> -- Quote within <strong>48h</strong></div>
                <div><span className="text-sL font-bold">Low</span> -- Quote within <strong>72h</strong></div>
              </div>
            </div>
          </div>
        </div>

        {/* 2026-11-30: Line Items + Authorized Signatory & Notes span the full
            content width, below the two-column block (like the Quote form). */}
        <div className="flex flex-col gap-[14px] mt-[14px]">
          <div className="bg-white border border-g200">
            <div className="p-[11px_18px] border-b border-g200"><span className="font-mono text-[9px] font-bold tracking-[2.5px] uppercase text-g500">Line Items <span className="text-red-mrt">*</span></span></div>
            <div className="p-[10px_12px]">
              <div className="overflow-x-auto">
                {errors.items && <div className="text-red-mrt text-[11px] font-medium mb-2">{errors.items}</div>}
                <table className="w-full border-collapse border border-g400 text-[12px] phone-card-table">
                  <thead className="bg-g100">
                    <tr>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 w-8">#</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-red-mrt px-2 py-1.5 text-left border border-g400 w-[300px] min-w-[300px]">Product Name *</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 w-[168px] min-w-[168px]">Description</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 w-[240px] min-w-[240px]">Billing Name</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 w-[72px] min-w-[72px] whitespace-nowrap">HSN Code</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-center border border-g400 w-20 min-w-[80px]">No of Barrels</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-center border border-g400 w-20 min-w-[80px]">Packing</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-center border border-g400 w-20 min-w-[80px]">Total Qty</th>
                      <th className="font-mono text-[8px] tracking-[1px] uppercase text-g500 px-2 py-1.5 text-left border border-g400 min-w-[250px] whitespace-nowrap">Packing Type</th>
                      <th className="w-8 border border-g400"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item, idx) => {
                      const packingNum = parseFloat(item.packing || '');
                      const totalQty = item.qty > 0 && packingNum > 0 ? item.qty * packingNum : null;
                      return (
                        <tr key={item.seq} className="hover:bg-g50/50">
                          <td className="px-2 py-[5px] border border-g400 align-middle font-mono font-bold text-g400 text-[11px] pc-seq">{item.seq}</td>
                          <td className="px-2 py-[5px] border border-g400 align-middle pc-wide" data-label="Product Name *">
                            <ProductSelect
                              value={item.desc}
                              names={productNames}
                              hsnMap={productHintMap}
                              strict
                              onChange={desc => {
                                const ni = [...items];
                                ni[idx] = withProduct(ni[idx], desc);
                                setItems(ni);
                                setErrors({ ...errors, items: '', itemsRow: '', itemsField: '' });
                              }}
                              error={errors.itemsField === 'product' && errors.itemsRow === String(idx)}
                            />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle pc-wide" data-label="Description">
                            <input type="text" value={item.productDetail || ''} title={item.productDetail || undefined} onChange={e => updateItem(idx, 'productDetail', e.target.value)} placeholder="Details (optional)" className="w-full bg-transparent outline-none text-[12px] font-sans text-blk" />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle pc-wide" data-label="Billing Name">
                            <BillingNameInput value={item.billingName} onChange={v => setItems(prev => prev.map((it, i) => i === idx ? withBilling(it, v) : it))} />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle bg-g100" data-label="HSN Code">
                            <input type="text" title="HSN Code (from the Billing Name)" value={item.hsn || ''} readOnly tabIndex={-1} className="w-full bg-transparent outline-none font-mono text-[11px] text-g500 cursor-default" />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle" data-label="No of Barrels">
                            <input type="number" min="0" value={item.qty || ''} onChange={e => { updateItem(idx, 'qty', Number(e.target.value)); if (errors.itemsField === 'qty') setErrors({ ...errors, items: '', itemsRow: '', itemsField: '' }); }}
                              className={`w-0 min-w-full bg-transparent outline-none font-mono text-[12px] text-center ${errors.itemsField === 'qty' && errors.itemsRow === String(idx) ? 'text-red-mrt ring-1 ring-red-mrt rounded-[2px]' : 'text-blk'}`} placeholder="0" />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle" data-label="Packing">
                            <input type="text" value={item.packing || ''} onChange={e => updateItem(idx, 'packing', e.target.value)} className="w-full bg-transparent outline-none text-[12px] font-sans text-blk text-center" />
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle bg-g100 text-center" data-label="Total Qty">
                            {totalQty !== null
                              ? <span className="font-mono text-[11px] text-g500">{totalQty}</span>
                              : <span className="text-g300 text-[11px]">—</span>}
                          </td>
                          <td className="px-2 py-[5px] border border-g400 align-middle pc-wide" data-label="Packing Type">
                            <PackingTypeSelect
                              options={packingTypeOptions}
                              value={item.packingType || ''}
                              onChange={val => updateItem(idx, 'packingType', val)}
                            />
                          </td>
                          <td className="px-1 py-[5px] border border-g400 align-middle pc-remove">
                            <button type="button" onClick={() => removeItem(idx)} disabled={items.length === 1} className="text-g400 hover:text-red-mrt p-1 transition-colors disabled:opacity-30" title="Remove">
                              <svg viewBox="0 0 16 16" width="13" height="13" className="fill-current"><path d="M5.5 1h5v1h-5V1zM3 3v1h10V3H3zm1 2v9h8V5H4zm2 1h1v7H6V6zm3 0h1v7H9V6z"/></svg>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="inline-flex items-center gap-[6px] p-[7px_9px] text-red-mrt cursor-pointer text-[12px] font-semibold border border-dashed border-red-mrt/25 rounded-[3px] transition-colors hover:bg-red-lt max-md:flex max-md:justify-center max-md:h-11 max-md:text-[14px]" onClick={addItem}>
                <svg viewBox="0 0 16 16" className="w-[13px] h-[13px] stroke-red-mrt fill-none stroke-2"><path d="M8 3v10M3 8h10"/></svg>
                Add Another Line Item
              </div>
            </div>
          </div>

          <div className="bg-white border border-g200 p-[18px_20px]">
            <div className="font-mono text-[8.5px] font-bold tracking-[2.5px] uppercase text-red-mrt mb-[12px] pb-[7px] border-b border-g200">Authorized Signatory & Notes</div>
            <div className="grid grid-cols-2 gap-[12px]">
              <div className="flex flex-col gap-2">
                <label className="block text-[10px] font-bold text-g500 uppercase tracking-[0.5px] mb-[4px]">Authorized Signatory</label>
                {/* Auto-derived from the logged-in user (resolvedSignatory) for a
                    new enquiry, or the saved record's own value when editing —
                    never manually editable, see store/index.tsx. */}
                {!editId && resolvedSignatory.status === 'unmapped' ? (
                  <div className="text-[12px] text-red-mrt bg-red-lt border border-red-mrt/20 rounded-[3px] px-3 py-2.5">
                    No signatory mapped for this account — contact MIS.
                  </div>
                ) : !editId && resolvedSignatory.status === 'needs-picker' ? (
                  <div className="text-[12px] text-g500 bg-g50 border border-g200 rounded-[3px] px-3 py-2.5">
                    Waiting for identity selection…
                  </div>
                ) : authName ? (
                  <div className="text-[13px] bg-g50 border border-g200 rounded-[3px] px-3 py-2.5 space-y-0.5">
                    <div className="font-bold text-blk">{authName}</div>
                    {authDesignation && <div className="text-g500">{authDesignation}</div>}
                    {authPhone && <div className="text-g400">{authPhone}</div>}
                  </div>
                ) : (
                  <div className="text-[12px] text-g400 italic bg-g50 border border-dashed border-g200 rounded-[3px] px-3 py-2.5">
                    No signatory on record
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Quote Required By</label>
                <input type="date" value={reqDate} onChange={e => setReqDate(e.target.value)} className="w-full font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
              </div>
              <div className="col-span-2">
                <label className="block text-[10px] font-bold text-g600 tracking-[0.5px] uppercase mb-[4px]">Internal Notes</label>
                <textarea placeholder="Context, urgency detail..." value={notes} onChange={e => setNotes(e.target.value)} className="w-full min-h-[68px] font-sans text-[13px] text-blk bg-white border border-g300 rounded-[3px] p-[8px_10px] outline-none focus:border-red-mrt focus:ring-[3px] focus:ring-red-lt" />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Phones: ONE pinned row — Cancel left, Save Enquiry (wide) right, and a "⋯" menu holding
          Save & Create Quote. 44px tall. Laptop: unchanged (same buttons, same order). */}
      <div className="flex items-center gap-2 p-[14px_20px] bg-g100 border-t border-g200 sticky bottom-0 max-md:p-3 max-md:[&>button]:h-11 max-md:[&>button]:justify-center">
        <Button variant="primary" onClick={() => handleSave(false)} disabled={isSaving} className="max-md:order-2 max-md:flex-1">
          {isSaving ? 'Saving...' : 'Save Enquiry'}
        </Button>
        <Button variant="dark" onClick={() => handleSave(true)} disabled={isSaving} className="max-md:hidden">
          {isSaving ? 'Saving...' : 'Save & Create Quote'}
        </Button>
        <Button variant="secondary" onClick={() => { if (confirmLeave()) navigate('/enquiries'); }} disabled={isSaving} className="max-md:order-1 max-md:px-4">Cancel</Button>
        <button type="button" onClick={() => setPhoneMoreOpen(o => !o)} disabled={isSaving} aria-label="More save options" aria-expanded={phoneMoreOpen}
          className="md:hidden order-3 w-11 shrink-0 rounded-[3px] border border-g300 bg-white text-[18px] leading-none text-g700 disabled:opacity-50">⋯</button>
        {phoneMoreOpen && (
          <div className="md:hidden absolute bottom-full right-3 mb-2 z-20 bg-white border border-g200 rounded-[6px] shadow-lg p-1.5 min-w-[220px]">
            <button type="button" disabled={isSaving} onClick={() => { setPhoneMoreOpen(false); handleSave(true); }}
              className="w-full h-11 px-3 text-left text-[14px] font-semibold text-blk rounded-[4px] hover:bg-g100 disabled:opacity-50">
              Save &amp; Create Quote
            </button>
          </div>
        )}
        <div className="ml-auto text-[11px] text-g500 max-md:hidden">Fields marked <span className="text-red-mrt">*</span> required</div>
        {errors.global && <div className="ml-4 text-red-mrt text-[11px] font-bold max-md:absolute max-md:bottom-full max-md:inset-x-0 max-md:ml-0 max-md:bg-red-50 max-md:border-t max-md:border-red-200 max-md:px-3 max-md:py-2 max-md:text-[12.5px]">{errors.global}</div>}
      </div>

      {contactSync.dialog}

      {dupConfirm && (
        <ConfirmDialog
          title="Possible duplicate"
          tone="lead"
          confirmLabel="Save as new lead"
          onConfirm={() => { const { andQuote } = dupConfirm; setDupConfirm(null); handleSave(andQuote, true); }}
          onCancel={() => setDupConfirm(null)}
        >
          "<strong>{custName}</strong>" looks like a company that already exists:
          <div className="mt-2 space-y-1">
            {similarCustomers.map(s => (
              <div key={s.customer.id} className="flex items-center justify-between gap-3 text-[11.5px] text-amber-800 bg-amber-50 border border-amber-300 rounded-[3px] px-2.5 py-1.5">
                <span>{s.message}</span>
                <button type="button" onClick={() => { pickExistingCustomer(s.customer); setDupConfirm(null); }}
                  className="shrink-0 font-bold text-[10.5px] uppercase tracking-wide text-amber-800 border border-amber-400 rounded-[3px] px-2 py-0.5 bg-white hover:bg-amber-100">
                  Use this
                </button>
              </div>
            ))}
          </div>
        </ConfirmDialog>
      )}

      {/* Contact sync — Case 3 toast (all slots full) */}
      {contactSyncMsg && (
        <div className="fixed bottom-5 right-5 z-50 max-w-[360px] max-md:left-4 max-md:right-4 max-md:max-w-none bg-amber-50 border border-amber-300 rounded-[4px] shadow-lg p-[12px_14px] flex items-start gap-2.5 animate-in slide-in-from-bottom-2 duration-300">
          <svg viewBox="0 0 20 20" fill="none" className="w-4 h-4 text-amber-500 shrink-0 mt-0.5"><path d="M10 2L2 17h16L10 2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/><path d="M10 8v4M10 14.5v.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
          <p className="text-[11.5px] text-amber-800 leading-relaxed flex-1">{contactSyncMsg}</p>
          <button type="button" onClick={() => setContactSyncMsg(null)} className="shrink-0 text-amber-400 hover:text-amber-700 ml-1 font-bold text-[16px] leading-none">×</button>
        </div>
      )}
    </div>
  );
}
