// Terminal output helpers. Colour only when writing to a terminal.
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const wrap = (code: number) => (s: string) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
export const bold = wrap(1);
export const dim = wrap(2);
export const green = wrap(32);
export const red = wrap(31);
export const yellow = wrap(33);
export const ok = (s: string) => console.log(`${green('✓')} ${s}`);
export const step = (s: string) => console.log(`${dim('·')} ${s}`);
export const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);

const STATE_COLOR: Record<string, (s: string) => string> = {
  AWAITING_BUNDLE: yellow, AWAITING_CUSTODY: yellow, PROTECTED: green, COUNTDOWN: red, RELEASED: bold, SUPERSEDED: dim,
};
export const state = (s: string) => (STATE_COLOR[s] ?? ((x: string) => x))(s.toLowerCase().replace('_', ' '));

export function ago(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function inTime(sec: number): string {
  if (sec < 90) return `${sec}s`;
  if (sec < 5400) return `${Math.round(sec / 60)}m`;
  if (sec < 129600) return `${Math.round(sec / 3600)}h`;
  return `${Math.round(sec / 86400)}d`;
}
