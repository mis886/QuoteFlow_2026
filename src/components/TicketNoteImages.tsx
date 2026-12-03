import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2 } from 'lucide-react';
import { useAppStore } from '../store';
import { getS3SignedUrl } from '../lib/s3';
import { fmtIST } from '../lib/utils';
import { flashErrorToast, flashSuccessToast } from '../lib/flashToast';
import type { Ticket } from '../lib/types';

// 2026-12-03: images in a ticket's note section. Used in the admin ticket panel
// (DetailPanel.tsx) and in the raiser's "My Tickets" card (TicketRaise.tsx).
// Both sides see every image; both can add; nobody can remove (the database
// enforces the same rule).
export function TicketNoteImages({ ticket, canUpload, compact = false }: { ticket: Ticket; canUpload: boolean; compact?: boolean }) {
  const { addTicketNoteImages } = useAppStore();
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const images = ticket.noteImages || [];

  // Signed preview links (they expire after an hour, so fetch on show).
  useEffect(() => {
    let cancelled = false;
    const missing = images.filter(img => !urls[img.path]);
    if (missing.length === 0) return;
    Promise.all(missing.map(async img => [img.path, await getS3SignedUrl(img.path)] as const)).then(pairs => {
      if (cancelled) return;
      setUrls(prev => {
        const next = { ...prev };
        for (const [p, u] of pairs) if (u) next[p] = u;
        return next;
      });
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [images.map(i => i.path).join('|')]);

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    const notImage = files.find(f => !f.type.startsWith('image/'));
    if (notImage) { flashErrorToast(`${notImage.name} is not an image.`); return; }
    setUploading(true);
    try {
      await addTicketNoteImages(ticket.id, files);
      flashSuccessToast(files.length === 1 ? 'Image added to note' : `${files.length} images added to note`);
    } catch {
      flashErrorToast('Could not add the image. Please try again.');
    } finally {
      setUploading(false);
    }
  };

  if (images.length === 0 && !canUpload) return null;
  const thumb = compact ? 'w-[64px] h-[64px]' : 'w-[88px] h-[88px]';

  return (
    <div className="space-y-2">
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map(img => (
            <a key={img.path} href={urls[img.path]} target="_blank" rel="noreferrer"
              title={`${img.name} · ${img.by}${img.at ? ' · ' + fmtIST(new Date(img.at), 'dd MMM, hh:mm a') : ''}`}
              className={`${thumb} block border border-g200 rounded-[3px] overflow-hidden bg-g50 hover:border-red-mrt transition-colors`}>
              {urls[img.path]
                ? <img src={urls[img.path]} alt={img.name} className="w-full h-full object-cover" />
                : <span className="w-full h-full flex items-center justify-center"><Loader2 size={14} className="animate-spin text-g400" /></span>}
            </a>
          ))}
        </div>
      )}
      {canUpload && (
        <>
          <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={onPick} />
          <button type="button" disabled={uploading} onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wide border border-g300 text-g600 bg-white rounded-[3px] px-3 py-1.5 hover:border-red-mrt hover:text-red-mrt transition-colors disabled:opacity-50 disabled:cursor-wait max-md:py-[10px] max-md:text-[12px]">
            {uploading ? <Loader2 size={12} className="animate-spin" /> : <ImagePlus size={13} />}
            {uploading ? 'Uploading…' : 'Upload image'}
          </button>
        </>
      )}
    </div>
  );
}
