// Sanity checks for what reception types, so wrong numbers never reach the reports.
import { toLatinDigits } from "@/lib/format";

// Contract cars are saved under the contract's number plus the car's own number after «/»
// (07809873635/92). The base must be a valid mobile; the suffix is the car's number in the contract.
const CAR_SUFFIX = /^(.*?)\s*\/\s*([0-9٠-٩]{1,4})\s*$/;

/** Iraqi mobile number, stored one way: 07XXXXXXXXX (11 digits). Accepts +964 / 00964 / spaces. */
export function normalizeIraqiPhone(raw: string): string {
    const car = (raw || "").match(CAR_SUFFIX);
    if (car) {
        const base = normalizeIraqiPhone(car[1]);
        return base ? `${base}/${toLatinDigits(car[2])}` : "";
    }
    let d = toLatinDigits(raw || "").replace(/[^\d+]/g, "");
    if (d.startsWith("+964")) d = "0" + d.slice(4);
    else if (d.startsWith("00964")) d = "0" + d.slice(5);
    else if (d.startsWith("964") && d.length === 12) d = "0" + d.slice(3);
    else if (d.startsWith("7") && d.length === 10) d = "0" + d;
    return d.replace(/\+/g, "");
}

export function phoneProblem(raw: string): string | null {
    const d = normalizeIraqiPhone(raw);
    if (!d) return "رقم الهاتف مطلوب.";
    if (!/^07\d{9}(\/\d{1,4})?$/.test(d)) return "رقم الهاتف يجب أن يكون 11 رقماً ويبدأ بـ 07 (مثل 07701234567). لسيارات العقود يُكتب رقم السيارة بعده: 07701234567/12.";
    return null;
}

export const UNKNOWN = "غير معروف";

/** Engine size: litres (1.6, 2.5L) or cc (1600), or «غير معروف». */
export function engineSizeProblem(raw: string): string | null {
    const v = toLatinDigits(raw || "").trim();
    if (!v) return "حجم المحرك مطلوب (أو اختر «غير معروف»).";
    if (v === UNKNOWN) return null;
    const m = v.replace(",", ".").match(/\d+(\.\d+)?/);
    if (!m) return "حجم المحرك غير مفهوم. اكتب رقماً مثل 2.5 أو 1600، أو اختر «غير معروف».";
    let n = parseFloat(m[0]);
    if (n >= 100) n = n / 1000; // written in cc
    if (n < 0.6 || n > 10) return `حجم المحرك (${v}) غير منطقي. المسموح من 0.6 إلى 10 لتر.`;
    return null;
}

/** A model year inside the model text («كامري 2022»), if any, must be 1950 … next year. */
export function modelYearProblem(model: string): string | null {
    // Also catches a mistyped 5-digit year («20112»), which the 4-digit pattern let through.
    const years = toLatinDigits(model || "").match(/\b(1[89]\d{2,}|2\d{3,})\b/g);
    if (!years) return null;
    const max = new Date().getFullYear() + 1;
    const bad = years.map(Number).find((y) => y < 1950 || y > max);
    return bad ? `سنة الموديل ${bad} غير منطقية. المسموح من 1950 إلى ${max}.` : null;
}

export function odometerProblem(raw: string): string | null {
    const n = Number(toLatinDigits(raw || "").replace(/\D/g, "") || 0);
    return n > 2_000_000 ? "قراءة العداد كبيرة جداً. تأكد من الرقم." : null;
}

/** Tire «205 / 55 / 16»: empty is fine; when typed it must be complete and in range. */
export function tireSizeProblem(raw: string): string | null {
    const parts = (raw || "").split("/").map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    const [w, a, d] = parts.map(Number);
    if (parts.length < 3) return "حجم الإطار ناقص. اكتبه كاملاً مثل 205 / 55 / 16 أو اتركه فارغاً.";
    if (w < 125 || w > 355 || a < 25 || a > 90 || d < 10 || d > 24) return `حجم الإطار (${raw}) غير منطقي. مثال صحيح: 205 / 55 / 16.`;
    return null;
}

/** First problem among the car fields of a reception card, or null. */
export function vehicleProblem(f: { engineSize: string; model: string; odometer: string; tireSize: string }): string | null {
    return vehicleFieldProblem(f)?.msg || null;
}

export type FieldProblem = { field: "engineSize" | "model" | "odometer" | "tireSize" | "phone" | "name" | "make"; msg: string };

/** Same checks as vehicleProblem, naming the field so the form can scroll to it and show the message under it. */
export function vehicleFieldProblem(f: { engineSize: string; model: string; odometer: string; tireSize: string }): FieldProblem | null {
    const checks: [FieldProblem["field"], string | null][] = [
        ["engineSize", engineSizeProblem(f.engineSize)], ["model", modelYearProblem(f.model)],
        ["odometer", odometerProblem(f.odometer)], ["tireSize", tireSizeProblem(f.tireSize)],
    ];
    const hit = checks.find(([, m]) => m);
    return hit ? { field: hit[0], msg: hit[1] as string } : null;
}

/** Bring a form field into view and focus it (its message shows under it). */
export function focusField(field: string) {
    requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-field="${field}"]`);
        if (!el) return;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus({ preventScroll: true });
    });
}
