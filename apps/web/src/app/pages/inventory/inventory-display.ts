/** Keep the operator-facing ID identical to the small printed label. */
export function inventoryIdentity(id: string, title: string) {
  const clean = title.replace(/\s+/g, " ").trim();
  const match = clean.match(/^([A-Z]{1,6}\d{1,8})\s+·\s+(.+)$/i);
  return { code: match?.[1] || id.slice(0, 8), name: match?.[2] || clean };
}
