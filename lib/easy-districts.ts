// Easy's districts vs the city saved on an order.
// Orders from nexo.ge carry OnWay's city id and name. Easy numbers its districts differently and the
// two sets overlap (OnWay 117 = Rustavi, Easy 117 = a village in Imereti), so an id counts only when
// the saved name is that district's name too.
export type EasyDistrict = {id: number; name: string}; // name = "რაიონი (ზონა)"

const norm = (s: unknown) => String(s ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("ka-GE");
const baseName = (name: string) => norm(name.replace(/\s*\([^()]*\)\s*$/, ""));

export const districtName = (district: unknown, zone: unknown) => `${String(district ?? "").trim()} (${String(zone ?? "").trim()})`;

// The district an order certainly means, or null when a person has to choose
// (e.g. "თბილისი", which Easy splits into many districts, or a village Easy does not list).
export function resolveDistrict<T extends EasyDistrict>(list: T[], cityId: unknown, city: unknown): T | null {
  const name = norm(city);
  if (!name) return null;
  const saved = list.find(d => d.id === Number(cityId) && norm(d.name) === name);
  if (saved) return saved;
  const full = list.filter(d => norm(d.name) === name);
  if (full.length === 1) return full[0];
  const last = norm(name.split(">").pop()); // OnWay writes villages as "ბათუმი > აჭარისწყალი"
  const same = list.filter(d => baseName(d.name) === last);
  if (same.length !== 1) return null;
  // A village may share its name with a district elsewhere: only a plain town name is certain.
  return name.includes(">") ? null : same[0];
}

// Only a preselected suggestion: a Tbilisi district named in the address ("ვაკე, ჭავჭავაძის 37").
export function suggestDistrict<T extends EasyDistrict>(list: T[], city: unknown, address: unknown): T | null {
  if (norm(city) !== "თბილისი") return null;
  const words = norm(address).split(/[^\p{L}]+/u);
  const hits = list.filter(d => /\(თბილისი\)$/.test(norm(d.name)) && words.includes(baseName(d.name)));
  return hits.length === 1 ? hits[0] : null;
}

// Search text that shows the likely districts first: the town without its last letter, so that
// "აბაშა" also finds "აბაშის სოფელი".
export function districtQuery(city: unknown): string {
  const town = norm(String(city ?? "").split(">")[0]).replace(/\s*\([^()]*\)$/, "");
  return town.length > 3 ? town.slice(0, -1) : town;
}
