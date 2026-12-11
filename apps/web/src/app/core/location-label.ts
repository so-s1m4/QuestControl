/** Presentation only. Integration IDs and editable names must keep their original values. */
export function locationLabel(name?: string | null): string {
  const label = name?.trim().replace(/_+/g, " ") || "";
  return label.replace(/^Escapers (?:Peolten|Poelten|Polten|Pölten)$/i, "Escapers St. Pölten");
}
