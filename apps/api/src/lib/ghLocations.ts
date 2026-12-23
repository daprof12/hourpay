import type { Place, StateEntry } from "./ngLocations.js";

// Ghana's 16 regions with their main towns and approximate centre points ("state" is the region).
const p = (name: string, lat: number, lng: number): Place => ({ name, lat, lng });

export const GH_LOCATIONS: StateEntry[] = [
  { state: "Ahafo", cities: [p("Goaso", 6.8036, -2.5172), p("Bechem", 7.0899, -2.0271), p("Duayaw Nkwanta", 7.1743, -2.0986)] },
  { state: "Ashanti", cities: [p("Kumasi", 6.6885, -1.6244), p("Ejisu", 6.7167, -1.4667), p("Obuasi", 6.2061, -1.6622), p("Mampong", 7.0627, -1.4001), p("Konongo", 6.6167, -1.2167), p("Bekwai", 6.4532, -1.5838), p("Tafo", 6.7356, -1.6147)] },
  { state: "Bono", cities: [p("Sunyani", 7.3349, -2.3123), p("Berekum", 7.4534, -2.584), p("Dormaa Ahenkro", 7.2776, -2.8782), p("Wenchi", 7.7392, -2.1046)] },
  { state: "Bono East", cities: [p("Techiman", 7.5909, -1.9344), p("Kintampo", 8.0563, -1.7306), p("Atebubu", 7.7506, -0.9856), p("Nkoranza", 7.5667, -1.7)] },
  { state: "Central", cities: [p("Cape Coast", 5.1053, -1.2466), p("Kasoa", 5.5345, -0.4168), p("Winneba", 5.3511, -0.6231), p("Mankessim", 5.2667, -1.0167), p("Agona Swedru", 5.531, -0.7009), p("Elmina", 5.0847, -1.3509)] },
  { state: "Eastern", cities: [p("Koforidua", 6.0941, -0.2591), p("Nkawkaw", 6.5513, -0.7663), p("Suhum", 6.0403, -0.4502), p("Nsawam", 5.8083, -0.3503), p("Akosombo", 6.2949, 0.0573), p("Akim Oda", 5.9266, -0.9858), p("Aburi", 5.8481, -0.1745)] },
  {
    state: "Greater Accra",
    cities: [
      p("Accra Central", 5.545, -0.207), p("Osu", 5.556, -0.182), p("East Legon", 5.638, -0.161), p("Madina", 5.683, -0.166), p("Achimota", 5.615, -0.227), p("Dansoman", 5.545, -0.267),
      p("Teshie", 5.583, -0.107), p("Spintex", 5.634, -0.1), p("Adenta", 5.7142, -0.1542), p("Tema", 5.6698, -0.0166), p("Ashaiman", 5.6878, -0.0386), p("Weija", 5.565, -0.343), p("Dome", 5.65, -0.236),
    ],
  },
  { state: "North East", cities: [p("Nalerigu", 10.5273, -0.3698), p("Walewale", 10.3517, -0.7985), p("Gambaga", 10.5299, -0.4428)] },
  { state: "Northern", cities: [p("Tamale", 9.4034, -0.8424), p("Yendi", 9.4427, -0.0099), p("Savelugu", 9.6244, -0.8253), p("Bimbilla", 8.8588, 0.0586)] },
  { state: "Oti", cities: [p("Dambai", 8.0662, 0.1795), p("Jasikan", 7.4064, 0.4686), p("Kadjebi", 7.5293, 0.4767), p("Nkwanta", 8.2596, 0.5176)] },
  { state: "Savannah", cities: [p("Damongo", 9.083, -1.8188), p("Salaga", 8.5508, -0.5187), p("Bole", 9.0342, -2.4853)] },
  { state: "Upper East", cities: [p("Bolgatanga", 10.7856, -0.8514), p("Bawku", 11.0616, -0.2417), p("Navrongo", 10.8956, -1.0921)] },
  { state: "Upper West", cities: [p("Wa", 10.0601, -2.5099), p("Lawra", 10.6417, -2.8975), p("Tumu", 10.8753, -1.9861)] },
  { state: "Volta", cities: [p("Ho", 6.6008, 0.4713), p("Hohoe", 7.1518, 0.4736), p("Keta", 5.9179, 0.9879), p("Aflao", 6.1167, 1.1833), p("Kpando", 6.9954, 0.2931), p("Sogakope", 6.0014, 0.5932)] },
  { state: "Western", cities: [p("Takoradi", 4.8976, -1.7603), p("Sekondi", 4.934, -1.7137), p("Tarkwa", 5.3018, -1.993), p("Axim", 4.8699, -2.2405), p("Prestea", 5.4327, -2.1429)] },
  { state: "Western North", cities: [p("Sefwi Wiawso", 6.2058, -2.4894), p("Bibiani", 6.4635, -2.3194), p("Enchi", 5.8162, -2.8217)] },
];
