'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowRight, ArrowUp, CalendarPlus } from 'lucide-react';
import { useToast } from '../../app/components/hooks/use-toast';
import { classCategoriesApi } from '../../services/reference-data';
import { rolloverApi } from '../../services/rollover';
import type { ClassCategory } from '../../types/reference-data';
import type { EnrolmentOutcome, RolloverAction, RolloverPreview, RolloverPreviewClass, RolloverResult } from '../../types/rollover';
import { FormDialog } from '../shared/form-dialog';
import { ErrorNotice } from '../shared/error-notice';

const ACTION_FROM_OUTCOME: Record<EnrolmentOutcome, RolloverAction> = {
  PROMOTED: 'PROMOTE',
  REPEATED: 'REPEAT',
  COMPLETED: 'COMPLETE',
};

/**
 * Everything the change of academic year needs, in one place:
 *
 *  - the promotion order of the classes (ECD A -> ECD B -> Grade 1 ...),
 *    which starts as the order the classes were entered;
 *  - "Start new academic year": creates the next year and moves every learner
 *    into it — whole classes promoted at once, with any learner kept in their
 *    class or marked completed instead. Safe to run again to fix a mistake.
 */
export function AcademicYearRolloverCard({ schoolId, classes }: { schoolId: string; classes: ClassCategory[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);

  const reorder = useMutation({
    mutationFn: (rows: { class_category_id: number; sort_order: number }[]) =>
      classCategoriesApi.update(schoolId, rows.map((row) => ({ school_id: schoolId, ...row }))),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['class_categories', schoolId] }),
    onError: (error) => toast({ title: 'Could not change the class order', description: (error as Error).message, variant: 'destructive' }),
  });

  // Swaps two neighbours, renumbering 1..n so classes that share a position
  // (or have gaps) end up in a clean, unambiguous order.
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= classes.length) return;
    const ordered = [...classes];
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    const changed = ordered
      .map((c, position) => ({ class_category_id: c.class_category_id, sort_order: position + 1, before: c.sort_order }))
      .filter((row) => row.sort_order !== row.before)
      .map(({ class_category_id, sort_order }) => ({ class_category_id, sort_order }));
    if (changed.length > 0) reorder.mutate(changed);
  };

  return (
    <div className="rounded-2xl border border-border/80 bg-card p-5" data-testid="card-academic-year-rollover">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">New academic year</h3>
          <p className="mt-1 max-w-xl text-xs leading-5 text-muted-foreground">
            At the end of the year, learners move up one class in the order below. Check the order first, then start the new year:
            promote whole classes, keep back individual learners, and mark the highest class as completed. Fees and payments
            already recorded stay with the year they belong to.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={classes.length === 0}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          data-testid="button-start-new-year"
        >
          <CalendarPlus size={14} /> Start new academic year
        </button>
      </div>

      <div className="mt-4">
        <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Promotion order</p>
        {classes.length === 0 ? (
          <p className="text-xs text-muted-foreground">Add class categories below first.</p>
        ) : (
          <ol className="flex flex-wrap items-center gap-1.5 text-xs">
            {classes.map((c, index) => (
              <li key={c.class_category_id} className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-secondary/40 py-1 pl-2.5 pr-1">
                  <span className="font-medium">{String(c.class_name).trim()}</span>
                  <button type="button" title={`Move ${c.class_name} earlier`} aria-label={`Move ${c.class_name} earlier`} disabled={index === 0 || reorder.isPending} onClick={() => move(index, -1)} className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-30">
                    <ArrowUp size={12} />
                  </button>
                  <button type="button" title={`Move ${c.class_name} later`} aria-label={`Move ${c.class_name} later`} disabled={index === classes.length - 1 || reorder.isPending} onClick={() => move(index, 1)} className="rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-30">
                    <ArrowDown size={12} />
                  </button>
                </span>
                {index < classes.length - 1 ? <ArrowRight size={12} className="text-muted-foreground" /> : <span className="text-muted-foreground">→ completed</span>}
              </li>
            ))}
          </ol>
        )}
      </div>

      {open && <RolloverDialog schoolId={schoolId} onClose={() => setOpen(false)} />}
    </div>
  );
}

function RolloverDialog({ schoolId, onClose }: { schoolId: string; onClose: () => void }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [sourceYearId, setSourceYearId] = useState<number | null>(null);
  const [target, setTarget] = useState({ academic_year_name: '', start_date: '', end_date: '' });
  const [actions, setActions] = useState<Record<string, RolloverAction>>({});
  const [step, setStep] = useState<'choose' | 'review' | 'done'>('choose');
  const [result, setResult] = useState<RolloverResult | null>(null);

  const previewQuery = useQuery({
    queryKey: ['rollover-preview', schoolId, sourceYearId],
    queryFn: () => rolloverApi.preview(schoolId, sourceYearId),
  });
  const preview = previewQuery.data;

  // Seed the form whenever a (different) year's preview arrives — adjusted
  // during render, React's pattern for state that follows a changing input.
  // A learner already decided in an earlier run starts from that decision.
  const [seededFrom, setSeededFrom] = useState<RolloverPreview | undefined>(undefined);
  if (preview && preview !== seededFrom && step === 'choose') {
    setSeededFrom(preview);
    if (preview.target) {
      setTarget({
        academic_year_name: preview.target.academic_year_name,
        start_date: preview.target.start_date.slice(0, 10),
        end_date: preview.target.end_date.slice(0, 10),
      });
      const seeded: Record<string, RolloverAction> = {};
      for (const group of preview.classes) {
        for (const learner of group.learners) {
          seeded[learner.learner_id] = learner.outcome ? ACTION_FROM_OUTCOME[learner.outcome] : learner.default_action;
        }
      }
      setActions(seeded);
    }
  }

  const counts = useMemo(() => {
    const totals = { PROMOTE: 0, REPEAT: 0, COMPLETE: 0 } as Record<RolloverAction, number>;
    Object.values(actions).forEach((action) => { totals[action] += 1; });
    return totals;
  }, [actions]);
  const learnerCount = Object.keys(actions).length;

  const apply = useMutation({
    mutationFn: () => rolloverApi.apply(schoolId, {
      source_academic_year_id: preview!.source!.academic_year_id,
      target,
      decisions: Object.entries(actions).map(([learner_id, action]) => ({ learner_id, action })),
    }),
    onSuccess: (outcome) => {
      setResult(outcome);
      setStep('done');
      toast({ title: `${outcome.academic_year.academic_year_name} is ready`, description: `${outcome.promoted} promoted, ${outcome.repeated} kept in class, ${outcome.completed} completed.` });
      // Everything keyed on enrolments or years changes.
      for (const key of ['academic_years', 'learners', 'balances', 'expected-fees', 'rollover-preview']) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (error) => toast({ title: 'Could not start the new year', description: (error as Error).message, variant: 'destructive' }),
  });

  const setClass = (group: RolloverPreviewClass, action: RolloverAction) =>
    setActions((current) => {
      const next = { ...current };
      group.learners.forEach((learner) => { next[learner.learner_id] = action; });
      return next;
    });

  const source = preview?.source;
  const targetValid = target.academic_year_name.trim() && target.start_date && target.end_date && target.end_date > target.start_date;

  return (
    <FormDialog
      open
      width="xl"
      title={step === 'done' ? 'New academic year started' : 'Start new academic year'}
      description={source && step !== 'done'
        ? `Moving learners from ${source.academic_year_name} to ${target.academic_year_name || 'the new year'}.`
        : undefined}
      onClose={onClose}
    >
      {previewQuery.isLoading && <p className="text-xs text-muted-foreground">Loading learners…</p>}
      <ErrorNotice error={previewQuery.error} />

      {preview && !source && <p className="text-xs text-muted-foreground">Add an academic year and enrol learners before starting a new one.</p>}

      {preview && source && step === 'choose' && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-4">
            <label className="text-[10px] font-semibold text-muted-foreground">
              Closing year
              <select
                value={source.academic_year_id}
                onChange={(e) => setSourceYearId(Number(e.target.value))}
                className="field mt-1 h-9 text-xs"
              >
                {preview.years.map((y) => <option key={y.academic_year_id} value={y.academic_year_id}>{y.academic_year_name}</option>)}
              </select>
            </label>
            <label className="text-[10px] font-semibold text-muted-foreground">
              New year
              <input value={target.academic_year_name} maxLength={20} onChange={(e) => setTarget((t) => ({ ...t, academic_year_name: e.target.value }))} className="field mt-1 h-9 text-xs" data-testid="input-new-year-name" />
            </label>
            <label className="text-[10px] font-semibold text-muted-foreground">
              Starts
              <input type="date" value={target.start_date} onChange={(e) => setTarget((t) => ({ ...t, start_date: e.target.value }))} className="field mt-1 h-9 text-xs" />
            </label>
            <label className="text-[10px] font-semibold text-muted-foreground">
              Ends
              <input type="date" value={target.end_date} onChange={(e) => setTarget((t) => ({ ...t, end_date: e.target.value }))} className="field mt-1 h-9 text-xs" />
            </label>
          </div>
          {preview.target?.academic_year_id && (
            <p className="text-[11px] text-muted-foreground">
              {preview.target.academic_year_name} already exists, so learners are added to it. Learners already moved keep their place unless you change them here.
            </p>
          )}

          {preview.classes.length === 0 && <p className="text-xs text-muted-foreground">Nobody is enrolled in {source.academic_year_name}.</p>}

          <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
            {preview.classes.map((group) => {
              const isTop = group.next_class_category_id === null;
              const wholeClass: RolloverAction = isTop ? 'COMPLETE' : 'PROMOTE';
              const allMoving = group.learners.every((l) => actions[l.learner_id] === wholeClass);
              return (
                <section key={group.class_category_id} className="rounded-xl border border-border/60 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold">
                      {group.class_name} <ArrowRight size={11} className="mx-1 inline text-muted-foreground" />
                      {isTop ? 'Completed' : group.next_class_name}
                      <span className="ml-2 font-normal text-muted-foreground">({group.learners.length} learner{group.learners.length === 1 ? '' : 's'})</span>
                    </h4>
                    <label className="flex items-center gap-1.5 text-[11px] font-medium">
                      <input
                        type="checkbox"
                        checked={allMoving}
                        onChange={(e) => setClass(group, e.target.checked ? wholeClass : 'REPEAT')}
                        data-testid={`checkbox-whole-class-${group.class_category_id}`}
                      />
                      {isTop ? 'Mark whole class completed' : `Promote whole class to ${group.next_class_name}`}
                    </label>
                  </div>
                  <ul className="mt-2 divide-y divide-border/50">
                    {group.learners.map((learner) => (
                      <li key={learner.learner_id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-xs">
                        <span>
                          {learner.first_name} {learner.last_name}
                          <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">{learner.learner_id}</span>
                          {learner.target_locked && (
                            <span className="ml-2 text-[10px] text-muted-foreground">already has {target.academic_year_name} fees — change their class on the Learners page</span>
                          )}
                        </span>
                        <select
                          value={actions[learner.learner_id] ?? learner.default_action}
                          onChange={(e) => setActions((current) => ({ ...current, [learner.learner_id]: e.target.value as RolloverAction }))}
                          className="field h-8 w-44 text-xs"
                          aria-label={`What happens to ${learner.first_name} ${learner.last_name}`}
                        >
                          {!isTop && <option value="PROMOTE">Promote to {group.next_class_name}</option>}
                          <option value="REPEAT">Keep in {group.class_name}</option>
                          <option value="COMPLETE">Completed / left</option>
                        </select>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
            <button type="button" onClick={onClose} className="rounded-lg px-3 py-2 text-xs font-semibold hover:bg-secondary">Cancel</button>
            <button
              type="button"
              disabled={!targetValid || learnerCount === 0}
              onClick={() => setStep('review')}
              className="rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              Review
            </button>
          </div>
        </div>
      )}

      {preview && source && step === 'review' && (
        <div className="space-y-4 text-xs">
          <p>
            <strong>{target.academic_year_name}</strong> ({target.start_date} to {target.end_date})
            {preview.target?.academic_year_id ? ' already exists and will be used.' : ' will be created.'}
          </p>
          <ul className="grid gap-2 sm:grid-cols-3">
            <li className="rounded-lg border border-border/60 p-3"><span className="block text-lg font-semibold">{counts.PROMOTE}</span>promoted to the next class</li>
            <li className="rounded-lg border border-border/60 p-3"><span className="block text-lg font-semibold">{counts.REPEAT}</span>kept in their class</li>
            <li className="rounded-lg border border-border/60 p-3"><span className="block text-lg font-semibold">{counts.COMPLETE}</span>completed / left (no {target.academic_year_name} fees)</li>
          </ul>
          <p className="text-muted-foreground">
            {source.academic_year_name} fees, payments and arrears are not changed. Payments for {source.academic_year_name} can still be recorded by choosing that year on the payment form.
          </p>
          <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-3">
            <button type="button" onClick={() => setStep('choose')} className="rounded-lg px-3 py-2 text-xs font-semibold hover:bg-secondary">Back</button>
            <button
              type="button"
              disabled={apply.isPending}
              onClick={() => apply.mutate()}
              className="rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              data-testid="button-confirm-new-year"
            >
              {apply.isPending ? 'Starting…' : `Start ${target.academic_year_name}`}
            </button>
          </div>
        </div>
      )}

      {step === 'done' && result && (
        <div className="space-y-3 text-xs">
          <p>
            {result.academic_year.academic_year_name} {result.created_year ? 'was created' : 'was updated'}: {result.promoted} promoted, {result.repeated} kept in class, {result.completed} completed
            {result.corrected > 0 && `, ${result.corrected} corrected from an earlier run`}.
          </p>
          {result.unchanged.length > 0 && (
            <div className="rounded-lg border border-border/60 p-3">
              <p className="font-semibold">Left unchanged</p>
              <ul className="mt-1 list-disc pl-4">
                {result.unchanged.map((u) => <li key={u.learner_id}>{u.name}: {u.reason}</li>)}
              </ul>
            </div>
          )}
          <div className="flex justify-end">
            <button type="button" onClick={onClose} className="rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90">Done</button>
          </div>
        </div>
      )}
    </FormDialog>
  );
}
