export const normalizeNativeProse = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('’', "'").toLowerCase();

export function topLevelProse(text: string) {
  const clauses: string[] = [];
  let fence: string | undefined;
  let example = false;
  let exampleBody = false;
  for (const line of text.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line.trim() === marker) fence = undefined;
      continue;
    }
    if (fence || /^(?: {4}|\t|\s*>|\s*["“‘]|\s*<!--)/u.test(line)) continue;
    const plain = normalizeNativeProse(line.trim()).replace(/^(?:#{1,6}|[-*+]|\d+[.)])\s+/u,'').replace(/^\[.\]\s+/u,'')
      .replace(/\*\*|__/gu,'');
    if (!plain) {
      if (exampleBody) example = exampleBody = false;
      continue;
    }
    if (/^(?:for example|example|quoted text|hypothetical|por ejemplo|ejemplo|texto citado|supongamos)\b/u.test(plain)) {
      example = true;
      exampleBody = false;
      continue;
    }
    if (example) {
      exampleBody = true;
      continue;
    }
    clauses.push(...plain.split(/(?<=[.!?;])\s+/u));
  }
  return clauses;
}
