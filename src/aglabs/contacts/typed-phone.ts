// AG LABS: a phone as people write it in Brazil. Upstream only accepts
// numbers typed with "+" and the country code; here "64 99999-1234" and
// "5564999991234" are understood too. Without the 55, only an 11-digit
// mobile (DDD + 9…) is certain: ten digits can be a number from the US or
// India. Anything else is returned untouched and upstream's check refuses it.
export function withCountryCode(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('+')) return value;
  const compact = value.replace(/[\s().-]/g, '').replace(/^0(?=\d{11}$)/, '');
  if (/^[1-9][1-9]9\d{8}$/.test(compact)) return `+55${compact}`;
  if (/^55[1-9][1-9](9\d{8}|[2-9]\d{7})$/.test(compact)) return `+${compact}`;
  return value;
}
