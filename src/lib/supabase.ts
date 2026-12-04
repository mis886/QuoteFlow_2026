import { createClient } from '@supabase/supabase-js';
import { AppSettings } from './types';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn('Supabase URL or Anon Key is missing. Database features will be disabled.');
}

export const supabase = createClient(
  supabaseUrl || 'https://nheujyknkqeimgpdfyiw.supabase.co',
  supabaseAnonKey || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5oZXVqeWtua3FlaW1ncGRmeWl3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODEzMzM2ODIsImV4cCI6MjA5NjkwOTY4Mn0.5j_CYqyjCNY1tGozklqY4iUnQh3HLpFBw8EiNeu05Dw',
);

async function urlToBase64(url: string): Promise<string> {
  const resp = await fetch(url);
  const blob = await resp.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// app_settings is always loaded by this column list, never select('*'): the Intelligence PIN
// hash (intel_pin_bcrypt) must never reach the browser, and once the access lock is applied
// signed-in users can't read that column at all (2026-12-04).
export const APP_SETTINGS_COLUMNS = 'id, header_url, sig_name, sig_des, sig_phone, sig_url, bank_name, bank_acc, bank_ifsc, bank_swift, '
  + 'updated_at, pipeline_tat, pipeline_tat_h, signatory_name, signatory_title, signatory_phone, pipeline_roles, '
  + 'gmail_enabled, gmail_labels, gmail_sync_freq, gmail_last_sync, sheets_webhook_url, sheets_drive_folder_id, has_intel_pin';

// Intelligence PIN (Customer Intel board + the PIN-guarded Settings tabs), checked in the database.
export type IntelPinResult = 'ok' | 'wrong' | 'locked' | 'no_pin' | 'invalid';
export async function checkIntelPin(pin: string): Promise<IntelPinResult> {
  const { data, error } = await supabase.rpc('check_intel_pin', { p_pin: pin });
  if (error) throw error;
  return data as IntelPinResult;
}
// mis@ / shishir@ / anil@ only (the database refuses anyone else). Blank removes the PIN.
export async function setIntelPin(pin: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('set_intel_pin', { p_pin: pin });
  if (error) throw error;
  return !!data;
}

export async function getSettings(): Promise<AppSettings | null> {
  const { data: row, error } = await supabase
    .from('app_settings')
    .select(APP_SETTINGS_COLUMNS)
    .eq('id', 'config')
    .single();
  const data = row as unknown as AppSettings | null;

  if (error && error.code !== 'PGRST116') {
    console.error('Error fetching settings:', error);
    return null;
  }
  if (data) {
    if (data.header_url?.startsWith('http')) {
      try { data.header_url = await urlToBase64(data.header_url); } catch { data.header_url = null; }
    }
    if (data.sig_url?.startsWith('http')) {
      try { data.sig_url = await urlToBase64(data.sig_url); } catch { data.sig_url = null; }
    }
  }
  return data;
}

export async function updateSettings(settings: Partial<AppSettings>) {
  const { data, error } = await supabase
    .from('app_settings')
    .upsert({ id: 'config', ...settings, updated_at: new Date().toISOString() });
  
  return { data, error };
}

export async function uploadPublicFile(bucket: string, path: string, file: File | Blob) {
  const { data, error } = await supabase.storage
    .from(bucket)
    .upload(path, file, { upsert: true });

  if (error) return { data: null, error };

  const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(data.path);
  return { data: urlData.publicUrl, error: null };
}

// Resolves a coa_document.storage_path value into a fetchable, absolute
// public URL. This column has held two different formats historically: the
// in-app "Upload New COA" flow (via uploadPublicFile above) stores the full
// public URL, but the 2022-23 bulk-import script stored a bare
// bucket-relative path instead (e.g. "bulk-import-2022-23/W0554.pdf"). A
// bare relative path passed straight to fetch()/window.open() resolves
// against this app's own origin rather than Supabase — and since this is an
// SPA with a catch-all route, that silently serves the index.html shell
// with a 200 status instead of a 404, corrupting the "download"/attachment.
// Re-deriving the URL from the bucket every time a COA doc is used (rather
// than trusting whatever format the stored value happens to be in) makes
// this correct for both already-inserted rows and future ones, with no
// need to backfill existing quotes' stored attachment data.
export function resolveCoaStorageUrl(storagePath: string): string {
  if (!storagePath) return storagePath;
  if (storagePath.startsWith('http')) return storagePath;
  return supabase.storage.from('coa-gc-documents').getPublicUrl(storagePath).data.publicUrl;
}

export async function signInWithGoogle() {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin
    }
  });
  return { data, error };
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  return { error };
}

