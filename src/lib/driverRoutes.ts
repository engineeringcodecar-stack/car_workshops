// Garage-branch line drivers: the route is a list of cities. It used to be free text, so the same line
// came in as «البصرة» / «بصرة» / «بصره». Reception now picks cities from this list, and old routes
// are folded onto the same spelling so the customers filter shows each line once.
export const ROUTE_CITIES = [
    "البصرة", "بغداد", "الناصرية", "العمارة", "الكوت", "الديوانية", "السماوة", "الحلة", "النجف", "كربلاء",
    "الرمادي", "الفلوجة", "بعقوبة", "تكريت", "سامراء", "كركوك", "الموصل", "أربيل", "السليمانية", "دهوك",
    "الزبير", "أبو الخصيب", "القرنة", "الفاو", "أم قصر", "سفوان", "الشطرة", "الرفاعي", "قلعة صالح", "المجر الكبير",
];

const key = (s: string) => s.trim()
    .replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ه$/g, "ة").replace(/\s+/g, " ")
    .replace(/^ال/, "");

const CANON = new Map(ROUTE_CITIES.map(c => [key(c), c]));

/** One city in its list spelling («بصره» → «البصرة»); an unknown name is only trimmed. */
export const normalizeCity = (s: string) => CANON.get(key(s)) || s.trim().replace(/\s+/g, " ");

export const ROUTE_SEP = " - ";

/** Split a stored route into cities, folding each onto the list spelling. */
export const routeCities = (route: string) =>
    String(route || "").split(/\s*[-–—،,/]\s*/).map(normalizeCity).filter(Boolean);

/** «بصره-بغداد» → «البصرة - بغداد». */
export const normalizeRoute = (route: string) => routeCities(route).join(ROUTE_SEP);
