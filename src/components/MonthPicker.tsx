"use client";

// Month picker with Iraqi month names. The browser's <input type="month"> shows the computer's
// language (it read «November 2026» on an English Windows), so the month is two selects instead.
export const IRAQI_MONTHS = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];

/** "2026-11" → «تشرين الثاني 2026». */
export const monthName = (ym: string) => {
    const [y, m] = ym.split("-").map(Number);
    return y && m ? `${IRAQI_MONTHS[m - 1]} ${y}` : ym;
};

export default function MonthPicker({ value, onChange, className = "input-field" }: { value: string; onChange: (ym: string) => void; className?: string }) {
    const [y, m] = value.split("-").map(Number);
    const now = new Date().getFullYear();
    const years = Array.from(new Set([now - 2, now - 1, now, now + 1, y].filter(Boolean))).sort();
    const set = (yy: number, mm: number) => onChange(`${yy}-${String(mm).padStart(2, "0")}`);
    return (
        <div className="flex gap-2" role="group" aria-label="الشهر">
            <select className={className} value={m || 1} onChange={e => set(y || now, Number(e.target.value))} aria-label="الشهر">
                {IRAQI_MONTHS.map((name, i) => <option key={i} value={i + 1}>{name}</option>)}
            </select>
            <select className={className} value={y || now} onChange={e => set(Number(e.target.value), m || 1)} aria-label="السنة">
                {years.map(yy => <option key={yy} value={yy}>{yy}</option>)}
            </select>
        </div>
    );
}
