/**
 * Builds the PostgREST `or` filter for the Customers search.
 *
 * The term is searched in name, FB name, phone, and address on the server
 * (all customers, not just the rows on screen). Characters that are part of
 * PostgREST's filter grammar (commas, parentheses, quotes) are removed first —
 * a raw comma in e.g. "Constabulary Road, Veterans Village" used to break the
 * whole query. Phone numbers also match regardless of spacing/dashes and of a
 * leading 0 vs +63 ("09236458766" finds "0923-645-8766" and "+63 923 645 8766").
 */

/** Removes PostgREST grammar characters and LIKE wildcards; collapses spaces. */
export function sanitizeSearchTerm(value: string): string {
  return value
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[%_,()"'\\*:]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

/** "0923 645-8766" → "%9%2%3%6%4%5%8%7%6%6%" (matches any separators, 0 / +63 prefix). */
export function phonePattern(term: string): string | null {
  let digits = term.replace(/\D/g, "");
  if (digits.length < 4) return null;
  if (digits.startsWith("63") && digits.length >= 11) digits = digits.slice(2);
  else if (digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length < 4) return null;
  return `%${digits.split("").join("%")}%`;
}

export function buildCustomerSearchFilter(rawTerm: string): string | null {
  const term = sanitizeSearchTerm(rawTerm);
  if (!term) return null;
  const like = `%${term}%`;
  const predicates = [
    `name.ilike.${like}`,
    `fb_name.ilike.${like}`,
    `phone.ilike.${like}`,
    `address.ilike.${like}`,
  ];
  const phone = phonePattern(term);
  // Only when the term is mostly a number, so "Unit 5" does not match random phones.
  if (phone && term.replace(/[\d\s+\-.]/g, "").length === 0) predicates.push(`phone.ilike.${phone}`);
  return predicates.join(",");
}
