// AG LABS: "Antonio Garcia De Souza" → "Antonio". A contact saved only as
// a number or as emojis has no name to greet with: undefined.
export function firstName(name: string | null | undefined): string | undefined {
  const words = (name ?? '').trim().split(/\s+/);
  const titled = /^(dra?|sra?|srta|prof[a]?)\.?$/i.test(words[0] ?? '') && words.length > 1;
  const picked = (titled ? words.slice(0, 2) : words.slice(0, 1)).join(' ');
  if (!/\p{L}/u.test(picked)) return undefined;
  const clean = picked.replace(/[^\p{L}\p{M}.'’ -]/gu, '').trim();
  // "MARIA" and "maria" read as "Maria"; "JP" and "DiEgo" stay as written.
  const shout = clean.length > 3 && clean === clean.toLocaleUpperCase('pt-BR');
  const lower = clean === clean.toLocaleLowerCase('pt-BR');
  return shout || lower
    ? clean.toLocaleLowerCase('pt-BR').replace(/(^|\s)\p{L}/gu, (c) => c.toLocaleUpperCase('pt-BR'))
    : clean || undefined;
}
