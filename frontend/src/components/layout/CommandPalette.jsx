import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CornerDownLeft, Search, User, BookOpen, Compass } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { useNavItems } from './useNav';
import { cn } from '@/lib/utils';

/** Ctrl/⌘+K — jumps between pages instantly and searches people & subjects the caller is allowed to see. */
export function CommandPalette({ open, onClose }) {
  const { user } = useAuth();
  const navItems = useNavItems();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [idx, setIdx] = useState(0);
  const input = useRef(null);

  useEffect(() => { if (open) { setQ(''); setIdx(0); setTimeout(() => input.current?.focus(), 10); } }, [open]);
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 180); return () => clearTimeout(t); }, [q]);

  const { data: remote = [] } = useQuery({ queryKey: ['search', debounced], queryFn: () => api.get('/search', { q: debounced }), enabled: open && debounced.length >= 2, staleTime: 15_000 });

  const results = useMemo(() => {
    const pages = navItems
      .filter((i) => !q || i.label.toLowerCase().includes(q.toLowerCase()))
      .map((i) => ({ kind: 'page', label: i.label, sub: 'Go to page', to: i.to, icon: Compass }));
    const found = remote.map((r) => ({ kind: r.type, label: r.label, sub: `${r.type} · ${r.sub}`, to: r.to, icon: r.type === 'subject' ? BookOpen : User }));
    return [...pages, ...found].slice(0, 14);
  }, [q, remote, navItems]);

  useEffect(() => setIdx(0), [results.length]);
  if (!open) return null;

  const go = (r) => { onClose(); if (r) nav(r.to); };
  const onKey = (e) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') go(results[idx]);
  };

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-start justify-center p-4 pt-[12vh]" onKeyDown={onKey}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} />
      <div role="dialog" aria-label="Command palette" className="relative w-full max-w-xl animate-fade-in overflow-hidden rounded-xl border bg-card shadow-2xl">
        <div className="flex items-center gap-2 border-b px-4">
          <Search className="h-4 w-4 text-muted-foreground" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages, people, subjects…" className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
          <kbd className="rounded border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">Esc</kbd>
        </div>
        <ul className="max-h-80 overflow-y-auto p-1.5 scroll-thin" role="listbox">
          {results.length === 0 && <li className="px-3 py-8 text-center text-xs text-muted-foreground">No matches</li>}
          {results.map((r, i) => (
            <li key={`${r.kind}-${r.to}-${r.label}`} role="option" aria-selected={i === idx} onMouseEnter={() => setIdx(i)} onClick={() => go(r)}
              className={cn('flex cursor-pointer items-center gap-3 rounded-md px-3 py-2', i === idx && 'bg-primary/10')}>
              <r.icon className="h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1"><p className="truncate text-sm">{r.label}</p><p className="truncate text-[11px] capitalize text-muted-foreground">{r.sub}</p></div>
              {i === idx && <CornerDownLeft className="h-3.5 w-3.5 text-muted-foreground" />}
            </li>
          ))}
        </ul>
      </div>
    </div>,
    document.body,
  );
}
