/**
 * A live age label ("9s ago", "10s ago", "1m ago") changes width when its number gains
 * a digit or its unit changes, and every element beside it moves with it, once a second.
 * The label is drawn over invisible copies of its widest forms, so its box keeps the
 * width of the widest one. Copies come from the label itself, which keeps them right in
 * any font and any wording around the age.
 */

const AGE = /\d+[smhd] ago|just now/;

/** The widest forms an age takes before it reaches three digits. */
export const WIDEST_AGES = ["just now", "00s ago", "00m ago", "00h ago", "00d ago"] as const;

/**
 * Copies of `label` with its age replaced by each of the widest forms; none when the
 * label holds no age, so a static label reserves nothing.
 */
export function ageLabelReserves(label: string): string[] {
  if (!AGE.test(label)) return [];
  return WIDEST_AGES.map((age) => label.replace(AGE, age));
}
