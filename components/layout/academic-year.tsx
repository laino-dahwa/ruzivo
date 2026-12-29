'use client';

import { createContext, useContext, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { currentAcademicYear } from '../../lib/client/current-academic-year';
import { academicYearsApi } from '@/services/reference-data';
import { request } from '@/services/http';

export function useYearSelection(schoolId: string | null) {
  const years = useQuery({
    queryKey: ['academic_years', schoolId],
    queryFn: () => academicYearsApi.list(schoolId!),
    enabled: !!schoolId,
  });
  const [temporary, setTemporary] = useState({ schoolId, id: '' });
  const override = temporary.schoolId === schoolId ? temporary.id : '';
  const setOverride = (id: string) => setTemporary({ schoolId, id });
  const preferred = currentAcademicYear(years.data);
  const active = years.data?.find(y => String(y.academic_year_id) === override) ?? preferred;
  return { years, preferred, active, setOverride };
}

export const YearContext = createContext<ReturnType<typeof useYearSelection> | null>(null);
export function useAcademicYear() {
  return useContext(YearContext)?.active;
}

export function YearSwitcher() {
  const state = useContext(YearContext);
  if (!state?.active) return null;
  const { active, years, preferred, setOverride } = state;
  return (
    <label className="flex items-center gap-2 text-xs font-medium">
      <span className="hidden lg:inline">{active === preferred ? 'Academic year' : 'Viewing'}</span>
      <select aria-label="Viewing academic year" title="Switch years for this visit" value={active.academic_year_id}
        onChange={e => setOverride(e.target.value === String(preferred?.academic_year_id) ? '' : e.target.value)}
        className="h-9 max-w-36 rounded-lg border border-border bg-card px-2 text-xs">
        {years.data?.map(y => <option key={y.academic_year_id} value={y.academic_year_id}>
          {y.academic_year_name}{y === preferred ? ' (default)' : ''}
        </option>)}
      </select>
    </label>
  );
}

export function DefaultYearCard({ schoolId }: { schoolId: string }) {
  const state = useContext(YearContext);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (id: string) => request<void>('/api/schools/' + encodeURIComponent(schoolId) + '/academic_years', {
      method: 'PUT', body: JSON.stringify({ academic_year_id: id ? Number(id) : null }),
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['academic_years', schoolId] });
      state?.setOverride('');
    },
  });
  const years = state?.years.data ?? [];
  return (
    <section className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-card p-5">
      <div>
        <h3 className="text-sm font-semibold">Default academic year</h3>
        <p className="mt-1 text-xs text-muted-foreground">Applies to everyone at this school. Use the header to browse another year for this visit.</p>
        {save.isError && <p role="alert" className="text-xs text-destructive">{save.error.message}</p>}
        <span role="status" className="text-xs">{save.isPending ? 'Saving…' : save.isSuccess ? 'Default saved' : ''}</span>
      </div>
      <select className="field h-10 w-52 text-sm" aria-label="Default academic year"
        disabled={!years.length || save.isPending}
        value={years.find(y => y.is_default)?.academic_year_id ?? ''}
        onChange={e => save.mutate(e.target.value)}>
        <option value="">Automatic (by date)</option>
        {years.map(y => <option key={y.academic_year_id} value={y.academic_year_id}>{y.academic_year_name}</option>)}
      </select>
    </section>
  );
}
