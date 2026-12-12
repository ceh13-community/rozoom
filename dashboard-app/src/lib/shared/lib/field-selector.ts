/**
 * A value for a kubectl `--field-selector`, escaped as Kubernetes does it (fields.EscapeValue):
 * a backslash, comma or equals sign inside the value stays part of the value instead of
 * starting another requirement.
 */
export function escapeFieldSelectorValue(value: string): string {
  return value.replace(/[\\,=]/g, (char) => `\\${char}`);
}
