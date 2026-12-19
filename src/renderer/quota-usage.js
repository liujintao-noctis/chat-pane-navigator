function quotaWindow(window) {
  if (!Number.isFinite(window?.usedPercent)) return null;
  return {
    used_percent: window.usedPercent,
    limit_window_seconds: Number.isFinite(window.windowDurationMins) ? window.windowDurationMins * 60 : null,
    reset_at: window.resetsAt ?? null,
  };
}

function quotaWindows(limit, allowed) {
  return {
    allowed,
    limit_reached: allowed === false || limit.rateLimitReachedType != null,
    primary_window: quotaWindow(limit.primary),
    secondary_window: quotaWindow(limit.secondary),
  };
}

export function composerQuotaFromCli(response) {
  const limit = response?.rateLimits;
  if (!limit) return null;
  const buckets = Object.entries(response.rateLimitsByLimitId ?? {});
  const core = response.rateLimitsByLimitId?.codex ?? limit;
  return {
    plan_type: core.planType ?? null,
    rate_limit_name: limit.limitName ?? null,
    rate_limit: quotaWindows(core, response.ordinaryUsageAllowed),
    credits: core.credits ? {
      has_credits: core.credits.hasCredits,
      unlimited: core.credits.unlimited,
      balance: core.credits.balance,
    } : null,
    additional_rate_limits: buckets
      .filter(([id, bucket]) => id !== 'codex' && bucket?.limitName && (bucket.primary || bucket.secondary))
      .map(([, bucket]) => ({
        limit_name: bucket.normalModelSlug || bucket.limitName,
        rate_limit: quotaWindows(bucket),
      })),
  };
}
