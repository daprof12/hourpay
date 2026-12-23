// Nigerian states (36 + FCT) with their main cities/areas and approximate centre points.
// Used to label jobs/workers by city, to filter by chosen areas, and to place a job pin when GPS is off.
// No external geocoder: the nearest centre point wins, which is good enough at city level.
import { haversineM } from "./util.js";
import { GH_LOCATIONS } from "./ghLocations.js";

export interface Place { name: string; lat: number; lng: number }
export interface StateEntry { state: string; cities: Place[] }

const p = (name: string, lat: number, lng: number): Place => ({ name, lat, lng });

export const NG_LOCATIONS: StateEntry[] = [
  { state: "Abia", cities: [p("Umuahia", 5.525, 7.49), p("Aba", 5.1066, 7.3667), p("Ohafia", 5.62, 7.83)] },
  { state: "Adamawa", cities: [p("Yola", 9.2035, 12.4954), p("Jimeta", 9.28, 12.46), p("Mubi", 10.2676, 13.2644)] },
  { state: "Akwa Ibom", cities: [p("Uyo", 5.0377, 7.9128), p("Eket", 4.6423, 7.9244), p("Ikot Ekpene", 5.1819, 7.7144)] },
  { state: "Anambra", cities: [p("Awka", 6.2105, 7.0741), p("Onitsha", 6.145, 6.788), p("Nnewi", 6.0199, 6.9177)] },
  { state: "Bauchi", cities: [p("Bauchi", 10.3103, 9.8439), p("Azare", 11.6765, 10.1948)] },
  { state: "Bayelsa", cities: [p("Yenagoa", 4.9247, 6.2642)] },
  { state: "Benue", cities: [p("Makurdi", 7.7322, 8.5391), p("Gboko", 7.325, 9.0), p("Otukpo", 7.1904, 8.13)] },
  { state: "Borno", cities: [p("Maiduguri", 11.8311, 13.151), p("Biu", 10.6129, 12.1946)] },
  { state: "Cross River", cities: [p("Calabar", 4.9757, 8.3417), p("Ikom", 5.9604, 8.7106), p("Ogoja", 6.6584, 8.7992)] },
  { state: "Delta", cities: [p("Asaba", 6.2, 6.73), p("Warri", 5.5167, 5.75), p("Sapele", 5.8941, 5.6767), p("Ughelli", 5.4899, 6.0026)] },
  { state: "Ebonyi", cities: [p("Abakaliki", 6.3249, 8.1137), p("Afikpo", 5.8925, 7.9354)] },
  { state: "Edo", cities: [p("Benin City", 6.335, 5.6037), p("Auchi", 7.0676, 6.2636), p("Ekpoma", 6.743, 6.139)] },
  { state: "Ekiti", cities: [p("Ado-Ekiti", 7.6211, 5.2214), p("Ikere", 7.4991, 5.2319)] },
  { state: "Enugu", cities: [p("Enugu", 6.4584, 7.5464), p("Nsukka", 6.8567, 7.3958)] },
  {
    state: "FCT Abuja",
    cities: [
      p("Garki", 9.03, 7.49), p("Wuse", 9.07, 7.48), p("Maitama", 9.087, 7.495), p("Asokoro", 9.04, 7.53), p("Jabi", 9.07, 7.42),
      p("Gwarinpa", 9.11, 7.41), p("Kubwa", 9.155, 7.322), p("Lugbe", 8.98, 7.37), p("Nyanya", 9.0, 7.58), p("Bwari", 9.28, 7.38),
      p("Gwagwalada", 8.94, 7.08), p("Kuje", 8.88, 7.23),
    ],
  },
  { state: "Gombe", cities: [p("Gombe", 10.2897, 11.1673)] },
  { state: "Imo", cities: [p("Owerri", 5.4836, 7.0333), p("Orlu", 5.7957, 7.0351), p("Okigwe", 5.8293, 7.3496)] },
  { state: "Jigawa", cities: [p("Dutse", 11.7562, 9.3389), p("Hadejia", 12.4498, 10.0444)] },
  { state: "Kaduna", cities: [p("Kaduna", 10.5105, 7.4165), p("Zaria", 11.0855, 7.7199), p("Kafanchan", 9.5833, 8.3)] },
  { state: "Kano", cities: [p("Kano", 12.0022, 8.592)] },
  { state: "Katsina", cities: [p("Katsina", 12.9908, 7.6018), p("Funtua", 11.5233, 7.3081), p("Daura", 13.0359, 8.318)] },
  { state: "Kebbi", cities: [p("Birnin Kebbi", 12.4539, 4.1975), p("Argungu", 12.7448, 4.5251)] },
  { state: "Kogi", cities: [p("Lokoja", 7.8023, 6.7333), p("Okene", 7.5512, 6.2359), p("Anyigba", 7.49, 7.17)] },
  { state: "Kwara", cities: [p("Ilorin", 8.4966, 4.5426), p("Offa", 8.1491, 4.7207)] },
  {
    state: "Lagos",
    cities: [
      p("Ikeja", 6.6018, 3.3515), p("Lekki", 6.4474, 3.4723), p("Victoria Island", 6.4281, 3.4219), p("Ikoyi", 6.452, 3.438),
      p("Lagos Island", 6.4549, 3.394), p("Surulere", 6.5, 3.35), p("Yaba", 6.5095, 3.3711), p("Ajah", 6.47, 3.57),
      p("Ikorodu", 6.6194, 3.5105), p("Alimosho", 6.55, 3.27), p("Festac", 6.4667, 3.2833), p("Oshodi", 6.555, 3.343),
      p("Maryland", 6.57, 3.367), p("Gbagada", 6.554, 3.39), p("Agege", 6.615, 3.32), p("Epe", 6.5841, 3.9834), p("Badagry", 6.415, 2.8813),
    ],
  },
  { state: "Nasarawa", cities: [p("Lafia", 8.4939, 8.5153), p("Keffi", 8.8486, 7.8736), p("Karu", 8.99, 7.64)] },
  { state: "Niger", cities: [p("Minna", 9.6139, 6.5569), p("Bida", 9.0804, 6.01), p("Suleja", 9.1806, 7.1794)] },
  {
    state: "Ogun",
    cities: [p("Abeokuta", 7.1475, 3.3619), p("Ijebu Ode", 6.8194, 3.9173), p("Sagamu", 6.8322, 3.6319), p("Ota", 6.6918, 3.23), p("Mowe", 6.81, 3.43)],
  },
  { state: "Ondo", cities: [p("Akure", 7.2571, 5.2058), p("Ondo", 7.0932, 4.8353), p("Owo", 7.1962, 5.5868)] },
  { state: "Osun", cities: [p("Osogbo", 7.7827, 4.5418), p("Ile-Ife", 7.4824, 4.5603), p("Ilesa", 7.6278, 4.7416), p("Ede", 7.74, 4.4361)] },
  { state: "Oyo", cities: [p("Ibadan", 7.3775, 3.947), p("Ogbomoso", 8.1333, 4.25), p("Oyo", 7.8526, 3.9312), p("Iseyin", 7.97, 3.6)] },
  { state: "Plateau", cities: [p("Jos", 9.8965, 8.8583), p("Pankshin", 9.33, 9.45)] },
  { state: "Rivers", cities: [p("Port Harcourt", 4.8156, 7.0498), p("Obio-Akpor", 4.87, 6.99), p("Bonny", 4.4516, 7.1702), p("Ahoada", 5.08, 6.65)] },
  { state: "Sokoto", cities: [p("Sokoto", 13.0059, 5.2476)] },
  { state: "Taraba", cities: [p("Jalingo", 8.8937, 11.3596), p("Wukari", 7.8714, 9.7779)] },
  { state: "Yobe", cities: [p("Damaturu", 11.747, 11.9608), p("Potiskum", 11.7091, 11.0694)] },
  { state: "Zamfara", cities: [p("Gusau", 12.1704, 6.6641), p("Kaura Namoda", 12.59, 6.59)] },
];

/** Every country whose places we know. State and region names don't repeat across countries, so a name alone is enough. */
const BY_COUNTRY: Record<string, StateEntry[]> = { NG: NG_LOCATIONS, GH: GH_LOCATIONS };
export const locationsOf = (country: string): StateEntry[] => BY_COUNTRY[country] ?? [];
const EVERY = Object.values(BY_COUNTRY).flat();
const ALL = Object.entries(BY_COUNTRY).flatMap(([country, list]) => list.flatMap((s) => s.cities.map((c) => ({ ...c, state: s.state, country }))));
export const countryOfState = (state: string) => ALL.find((c) => c.state === state)?.country ?? null;

/** Nearest known city to a point (of this country, when one is given and we know its places). */
export function nearestPlace(lat: number, lng: number, country?: string): { state: string; city: string; distanceM: number } {
  const own = country && BY_COUNTRY[country] ? ALL.filter((c) => c.country === country) : ALL;
  let best = own[0];
  let bestD = Infinity;
  for (const c of own) {
    const d = haversineM(lat, lng, c.lat, c.lng);
    if (d < bestD) (best = c), (bestD = d);
  }
  return { state: best.state, city: best.name, distanceM: Math.round(bestD) };
}

export function findCity(state: string, city: string): Place | undefined {
  return EVERY.find((s) => s.state === state)?.cities.find((c) => c.name === city);
}
/** A known state or region (in this country, when one is given). */
export const isState = (state: string, country?: string) => (country ? locationsOf(country) : EVERY).some((s) => s.state === state);

export interface Area { state: string; city: string | null }
/** A place matches an area when the state matches and the area's city is empty (whole state) or equal. */
export const inAreas = (areas: Area[], place: { state: string; city: string }) =>
  areas.some((a) => a.state === place.state && (!a.city || a.city === place.city));

export interface LocationPrefs { mode: "nearby" | "areas"; radiusKm: number; areas: Area[] }
export const DEFAULT_PREFS: LocationPrefs = { mode: "nearby", radiusKm: 10, areas: [] };
