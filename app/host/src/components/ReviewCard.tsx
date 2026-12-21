import { tr } from '../lib/i18n';
import { Icon } from './ui';

export interface ReviewCardData {
  status: 'running' | 'completed' | 'timed-out' | 'failed';
  summary: string;
  files: string[];
  durationMs?: number | null;
}

export function ReviewCard({ review }: { review: ReviewCardData }) {
  const running = review.status === 'running';
  const failed = review.status === 'failed' || review.status === 'timed-out';
  return <section className="review-card" data-state={review.status} aria-label={tr('Read-only review')}>
    <div className="review-card__head"><Icon name={failed ? 'x' : running ? 'refresh' : 'check'} size={15}/><strong>{tr(running ? 'Read-only review in progress' : failed ? 'Read-only review needs attention' : 'Read-only review')}</strong>{review.durationMs ? <span className="xs muted">{tr(`${Math.round(review.durationMs / 1000)}s`)}</span> : null}</div>
    <p className="small">{tr(review.summary || (running ? 'Checking changed files without editing them.' : 'No review summary.'))}</p>
    {review.files.length ? <details className="review-card__files"><summary>{tr(review.files.length === 1 ? '1 changed file reviewed' : '{0} changed files reviewed', [review.files.length])}</summary><ul>{review.files.map(file => <li key={file}><code>{file}</code></li>)}</ul></details> : null}
  </section>;
}
