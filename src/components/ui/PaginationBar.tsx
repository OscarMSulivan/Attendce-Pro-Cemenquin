import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationBarProps {
  totalItems: number;
  page: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  pageSizeOptions?: number[];
  itemLabel?: string;
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  totalItems,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [25, 50, 100],
  itemLabel = 'registros',
}) => {
  if (totalItems === 0) return null;

  const isAll = pageSize <= 0;
  const totalPages = isAll ? 1 : Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = isAll ? 1 : (safePage - 1) * pageSize + 1;
  const endIdx = isAll ? totalItems : Math.min(totalItems, safePage * pageSize);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-white/[0.07] bg-[#171821]/60 text-xs">
      <div className="flex items-center gap-2 text-[#87888C]">
        <span className="font-mono tabular-nums">
          Mostrando <strong className="text-white">{startIdx}–{endIdx}</strong> de{' '}
          <strong className="text-white">{totalItems}</strong> {itemLabel}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-[11px] text-[#87888C]">
          <span>Mostrar:</span>
          <select
            value={pageSize}
            onChange={e => {
              onPageSizeChange(Number(e.target.value));
              onPageChange(1);
            }}
            className="px-2 py-1 rounded-lg bg-[#21222D] border border-white/10 text-white text-xs font-mono cursor-pointer outline-none"
          >
            {pageSizeOptions.map(opt => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
            <option value={0}>Todos</option>
          </select>
        </label>

        {!isAll && totalPages > 1 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => onPageChange(safePage - 1)}
              className="px-2.5 py-1 rounded-lg bg-[#21222D] hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Anterior
            </button>
            <span className="px-2 font-mono text-[11px] text-slate-300 tabular-nums">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => onPageChange(safePage + 1)}
              className="px-2.5 py-1 rounded-lg bg-[#21222D] hover:bg-white/10 border border-white/10 text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed flex items-center gap-1 cursor-pointer"
            >
              Siguiente
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
