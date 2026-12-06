import type { ReputationView } from '@/lib/shared/market-jobs';

/** A score out of five as filled and empty marks. */
export function Score({ value }: { value: number }) {
  const full = Math.round(value);
  return (
    <span className="score" aria-label={`${value} out of 5`}>
      <span className="score-marks" aria-hidden>
        {'★'.repeat(full)}
        <span className="faint">{'★'.repeat(5 - full)}</span>
      </span>{' '}
      {value.toFixed(1)}
    </span>
  );
}

/** A Provider's score and counters on one line, for lists. Null while the index catches up. */
export function ReputationLine({ reputation }: { reputation: ReputationView | null }) {
  if (reputation === null) return <span className="faint">Reputation loading…</span>;
  const { averageScore, reviewCount, jobsCompleted } = reputation;
  return (
    <span className="rep" title="Reputation from the Escrow">
      {averageScore === null ? (
        <span className="faint">No reviews yet</span>
      ) : (
        <>
          <Score value={averageScore} />{' '}
          <span className="faint">
            ({reviewCount} {reviewCount === 1 ? 'review' : 'reviews'})
          </span>
        </>
      )}
      <span className="faint">
        {' '}
        · {jobsCompleted} {jobsCompleted === 1 ? 'job' : 'jobs'} done
      </span>
    </span>
  );
}
