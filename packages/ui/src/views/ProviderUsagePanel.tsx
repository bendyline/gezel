import { formatUsd } from '@bendyline/gezel';
import type { ProviderUsage, QuotaBucket } from '@bendyline/gezel-client';
import { formatQuotaAmount, humanizeBucketName, quotaUsedPercent } from '../quota-format.js';

/** Quota buckets and turn counts for one cloud provider, in a settings section that names it. */
export function ProviderUsagePanel({
  data,
  showCost = false,
}: {
  data: ProviderUsage;
  /** Only where the provider reports dollars. Copilot's cost counts premium requests. */
  showCost?: boolean;
}) {
  return (
    <div className="provider-usage-panel">
      <div className="usage-grid">
        {data.quotaBuckets.map((b) => (
          <QuotaBucketCard key={b.name} bucket={b} />
        ))}
        <div className="usage-card">
          <div className="usage-label">Today</div>
          <div className="usage-value">
            {data.todayTurns} turns{showCost && ` · ${formatUsd(data.todayCost)}`}
          </div>
          <div className="usage-detail">
            <span>
              {data.todayTokensIn.toLocaleString()} in / {data.todayTokensOut.toLocaleString()} out
              tokens
            </span>
          </div>
        </div>
        <div className="usage-card">
          <div className="usage-label">Since startup</div>
          <div className="usage-value">
            {data.totalTurns} turns{showCost && ` · ${formatUsd(data.totalCost)}`}
          </div>
          <div className="usage-detail">
            <span>
              {data.totalTokensIn.toLocaleString()} in / {data.totalTokensOut.toLocaleString()} out
              tokens
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function QuotaBucketCard({ bucket }: { bucket: QuotaBucket }) {
  if (bucket.isUnlimited) {
    return (
      <div className="usage-card usage-card-wide">
        <div className="usage-label">{humanizeBucketName(bucket.name)}</div>
        <div className="usage-value">Unlimited</div>
      </div>
    );
  }
  const used = quotaUsedPercent(bucket);
  return (
    <div className="usage-card usage-card-wide">
      <div className="usage-label">{humanizeBucketName(bucket.name)}</div>
      <div className="usage-bar-track">
        <div
          className={`usage-bar-fill${used > 80 ? ' usage-bar-warn' : ''}`}
          style={{ width: `${Math.min(used, 100)}%` }}
        />
      </div>
      <div className="usage-detail">
        <span>
          {formatQuotaAmount(bucket, bucket.used)} / {formatQuotaAmount(bucket, bucket.limit)} (
          {used}%)
        </span>
        <span>
          {formatQuotaAmount(bucket, bucket.remaining)} remaining
          {bucket.resetDate ? ` · resets ${bucket.resetDate}` : ''}
        </span>
      </div>
      {bucket.overage > 0 && (
        <div className="usage-overage">{formatQuotaAmount(bucket, bucket.overage)} overage</div>
      )}
    </div>
  );
}
