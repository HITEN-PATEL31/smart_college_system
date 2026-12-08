import { useEffect, useState } from 'react';
import { flexRender, getCoreRowModel, getSortedRowModel, getPaginationRowModel, getFilteredRowModel, useReactTable } from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Button } from './button';
import { Input } from './form';
import { Skeleton, EmptyState } from './misc';
import { cn } from '@/lib/utils';

// One shared empty array: a fresh `[]` default on every render made TanStack Table think the data changed, reset the page
// index, re-render, and so on forever while a list was still loading (thousands of renders per second → frozen page).
const EMPTY = [];

/**
 * TanStack Table wrapper: client-side sort + filter + pagination.
 * For server-paginated data pass `manual` with `pageCount`/`page`/`onPageChange`.
 */
export function DataTable({ columns, data: rawData, loading, searchable = true, searchPlaceholder = 'Filter…', pageSize = 15, toolbar, empty = 'No records found', onRowClick, manual, page, pageCount, onPageChange, rowClassName }) {
  const data = rawData ?? EMPTY;
  const [sorting, setSorting] = useState([]);
  const [globalFilter, setGlobalFilter] = useState('');
  const table = useReactTable({
    data, columns,
    state: { sorting, globalFilter },
    onSortingChange: (u) => { setSorting(u); table.setPageIndex(0); },
    onGlobalFilterChange: (u) => { setGlobalFilter(u); table.setPageIndex(0); },
    autoResetPageIndex: false, // reset explicitly (above) — never as a side effect of the data array changing
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: manual ? undefined : getPaginationRowModel(),
    initialState: { pagination: { pageSize } },
    manualPagination: !!manual,
  });
  const rows = table.getRowModel().rows;
  const pIndex = manual ? page - 1 : table.getState().pagination.pageIndex;
  const pCount = manual ? pageCount : table.getPageCount();
  // the data shrank below the current page (e.g. a filter returned fewer rows): step back instead of showing an empty page
  useEffect(() => { if (!manual && pCount > 0 && pIndex >= pCount) table.setPageIndex(pCount - 1); }, [manual, pCount, pIndex, table]);
  const goto = (i) => (manual ? onPageChange(i + 1) : table.setPageIndex(i));

  return (
    <div className="space-y-3">
      {(searchable || toolbar) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {searchable ? (
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input value={globalFilter} onChange={(e) => setGlobalFilter(e.target.value)} placeholder={searchPlaceholder} className="pl-8" aria-label="Filter table" />
            </div>
          ) : <span />}
          {toolbar}
        </div>
      )}
      <div className="overflow-hidden rounded-lg border bg-card">
        <div className="scroll-thin overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-sm">
            <thead className="bg-muted/60 text-xs uppercase tracking-wide text-muted-foreground">
              {table.getHeaderGroups().map((hg) => (
                <tr key={hg.id}>
                  {hg.headers.map((h) => {
                    const canSort = h.column.getCanSort();
                    const dir = h.column.getIsSorted();
                    return (
                      <th key={h.id} className={cn('whitespace-nowrap px-3 py-2 font-medium', h.column.columnDef.meta?.className)}>
                        {h.isPlaceholder ? null : canSort ? (
                          <button className="inline-flex items-center gap-1 hover:text-foreground" onClick={h.column.getToggleSortingHandler()}>
                            {flexRender(h.column.columnDef.header, h.getContext())}
                            {dir === 'asc' ? <ArrowUp className="h-3 w-3" /> : dir === 'desc' ? <ArrowDown className="h-3 w-3" /> : null}
                          </button>
                        ) : flexRender(h.column.columnDef.header, h.getContext())}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y">
              {loading
                ? Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i}>{columns.map((_c, j) => <td key={j} className="px-3" style={{ paddingBlock: 'var(--row-py)' }}><Skeleton className="h-4 w-full max-w-[140px]" /></td>)}</tr>
                  ))
                : rows.map((r) => (
                    <tr key={r.id} onClick={onRowClick ? () => onRowClick(r.original) : undefined}
                      className={cn('transition-colors hover:bg-muted/40', onRowClick && 'cursor-pointer', rowClassName?.(r.original))}>
                      {r.getVisibleCells().map((c) => (
                        <td key={c.id} className={cn('px-3 align-middle', c.column.columnDef.meta?.className)} style={{ paddingBlock: 'var(--row-py)' }}>
                          {flexRender(c.column.columnDef.cell, c.getContext())}
                        </td>
                      ))}
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
        {!loading && rows.length === 0 && <EmptyState title={empty} className="border-0" />}
        {pCount > 1 && (
          <div className="flex items-center justify-between border-t px-3 py-2 text-xs text-muted-foreground">
            <span>Page {pIndex + 1} of {pCount}</span>
            <div className="flex gap-1">
              <Button variant="outline" size="sm" onClick={() => goto(pIndex - 1)} disabled={pIndex <= 0} aria-label="Previous page"><ChevronLeft className="h-3.5 w-3.5" /></Button>
              <Button variant="outline" size="sm" onClick={() => goto(pIndex + 1)} disabled={pIndex >= pCount - 1} aria-label="Next page"><ChevronRight className="h-3.5 w-3.5" /></Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
