/**
 * Display helpers.
 *
 * Every one of these renders `null` as "N/A" rather than as a zero. A missing
 * measurement and a measurement of zero are different facts, and Hydra is not
 * allowed to blur them.
 */

export const NA = 'N/A';

export function formatTokens(total: number | null): string {
  if (total === null) return NA;
  if (total < 1000) return `${total}`;
  if (total < 1_000_000) return `${(total / 1000).toFixed(total < 10_000 ? 1 : 0)}k`;
  return `${(total / 1_000_000).toFixed(2)}M`;
}

export function formatNumber(value: number | null): string {
  return value === null ? NA : value.toLocaleString('en-US');
}

export function formatCost(usd: number | null): string {
  return usd === null ? NA : `$${usd.toFixed(4)}`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return NA;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function formatClock(epochMs: number | null): string {
  if (epochMs === null) return NA;
  const date = new Date(epochMs);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatDateTime(epochMs: number | null): string {
  return epochMs === null ? NA : new Date(epochMs).toLocaleString();
}

function pad(value: number): string {
  return value.toString().padStart(2, '0');
}
