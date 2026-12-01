export const inlineMarks = ['strong', 'em', 'del', 'code', 'u', 's', 'mark', 'sub', 'sup', 'p'] as const;
export type InlineMark = typeof inlineMarks[number];
export interface InlineTextRun {
  text: string;
  marks: InlineMark[];
  protectedId?: number;
  label?: string;
}

export function appendTextRun(runs: InlineTextRun[], text: string, marks: InlineMark[]) {
  if (!text) return;
  const previous = runs.at(-1);
  if (previous && previous.protectedId === undefined && previous.marks.join() === marks.join()) previous.text += text;
  else runs.push({ text, marks });
}
