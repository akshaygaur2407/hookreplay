export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;

/** A message to show next to the form, or null when the change can go ahead. */
export function validateNewPassword(current: string, next: string, confirm: string): string | null {
  if (next.length < MIN_PASSWORD) {
    return `The new password must be at least ${MIN_PASSWORD} characters.`;
  }
  if (next.length > MAX_PASSWORD) {
    return `The new password must be at most ${MAX_PASSWORD} characters.`;
  }
  if (next === current) return "The new password must be different from the current one.";
  if (next !== confirm) return "The two new passwords don't match.";
  return null;
}