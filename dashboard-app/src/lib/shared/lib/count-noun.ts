/** "1 route", "2 routes": a count with the noun in the right number (English). */
export function countNoun(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
