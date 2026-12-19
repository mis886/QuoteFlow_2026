// 2026-12-19: view-only DO PDF for the Bhiwandi list (bhiwandi@ can't open the
// Outward form). Loads the saved DO from stock_movements — every line with this
// DO number — builds the same OutwardDO the Outward form's PDF button builds
// (NewStockOutward.tsx buildOutwardData + its edit-mode load), and opens the
// PDF from generateOutwardPDF in a new tab. Nothing is saved, edited or emailed.
import { supabase } from './supabase';
import { generateOutwardPDF } from './pdfGenerator';
import { mapRow } from '../pages/StockMovements';
import { PRODUCTS } from './stockInwardProducts';
import { billingNameFor } from './lineItemProducts';
import { isTransferParty } from './utils';
import type { AppSettings, AuthorizedSignatory, CompanyUnit, Customer, OutwardDO } from './types';

/** The saved DO as the PDF takes it, or null when the DO is gone. */
export async function loadOutwardDO(doNumber: string): Promise<OutwardDO | null> {
  const { data, error } = await supabase.from('stock_movements').select('*')
    .eq('type', 'outward').eq('do_number', doNumber)
    .order('do_line_no', { ascending: true }).order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  if (!data?.length) return null;
  const lines = data.map(r => ({
    whLotNo: r.wh_lot_no || undefined,
    inwardDate: r.inward_date || undefined,
    productName: (r.product_name || '').trim(),
    productCode: r.product_code || PRODUCTS.find(p => p.name === r.product_name)?.code || undefined,
    billingName: r.billing_name || billingNameFor(r.product_name || '') || undefined,
    numArticles: r.num_articles || undefined,
    packing: r.packing ?? undefined,
    totalQty: r.total_qty ?? undefined,
    packagingType: r.packaging_type || undefined,
    weightType: r.weight_type || undefined,
  }));
  return { ...mapRow(data[0]), ...lines[0], lines };
}

/**
 * Opens the DO's PDF in a new tab. The tab is opened straight away (inside the
 * click, so the browser doesn't block it) and gets the PDF once it is built.
 */
export async function openOutwardDoPdf(doNumber: string, store: {
  customers: Customer[]; settings: AppSettings | null; signatories: AuthorizedSignatory[]; units: CompanyUnit[];
}): Promise<void> {
  const tab = window.open('', '_blank');
  if (tab) {
    tab.opener = null;
    tab.document.title = `DO ${doNumber}`;
    tab.document.body.style.font = '14px sans-serif';
    tab.document.body.textContent = `Opening DO ${doNumber}…`;
  }
  try {
    const m = await loadOutwardDO(doNumber);
    if (!m) throw new Error(`DO ${doNumber} was not found — it may have been deleted.`);
    const customer = isTransferParty(m.partyName) ? undefined : store.customers.find(c => c.name === m.partyName);
    const pdf = await generateOutwardPDF(m, customer, store.settings, store.signatories.find(s => s.is_default),
      store.units.find(u => u.is_default), false);
    const url = URL.createObjectURL(pdf.output('blob'));
    // Not revoked: the new tab keeps reading it (e.g. its own download / print).
    if (tab) tab.location.href = url; else window.open(url, '_blank', 'noopener');
  } catch (e: any) {
    const msg = `Could not open DO ${doNumber}: ${e?.message || e}`;
    if (tab) tab.document.body.textContent = msg; else alert(msg);
  }
}
