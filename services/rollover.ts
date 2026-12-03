import type { RolloverPreview, RolloverRequest, RolloverResult } from '@/types/rollover';
import { request } from './http';

/** "Start new academic year" — see app/api/schools/[school_id]/academic_years/rollover/route.ts. */
export const rolloverApi = {
  preview: (schoolId: string, sourceAcademicYearId?: number | null) =>
    request<RolloverPreview>(
      `/api/schools/${schoolId}/academic_years/rollover${sourceAcademicYearId ? `?source_academic_year_id=${sourceAcademicYearId}` : ''}`,
    ),
  apply: (schoolId: string, body: RolloverRequest) =>
    request<RolloverResult>(`/api/schools/${schoolId}/academic_years/rollover`, { method: 'POST', body: JSON.stringify(body) }),
};
