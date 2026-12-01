export function readPlannerMemo(details: string): string {
  return details.replace(/^<!-- ssu-lms-helper:memo:v1:(?:plain|markdown) -->(?:\r?\n|$)/, "");
}

export function memoTaskOffset(body: string, start: number): number | undefined {
  const match = /^(?:[-+*]|\d{1,9}[.)])[ \t]+\[[ xX\t]\]/.exec(body.slice(start));
  return match ? start + match[0].length - 2 : undefined;
}

export function toggleMemoTask(body: string, offset: number, checked: boolean): string {
  if (!Number.isInteger(offset) || !/^\[[ xX\t]\]$/.test(body.slice(offset - 1, offset + 2))) return body;
  if (/[xX]/.test(body[offset]!) === checked) return body;
  return body.slice(0, offset) + (checked ? "x" : " ") + body.slice(offset + 1);
}
