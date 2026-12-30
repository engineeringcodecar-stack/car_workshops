// The odometer is stored as the number read off the car plus its unit (inspection_reports.odometer_unit:
// 'km' or 'mi'). Every screen and print shows the unit that was saved — a reading in miles stays miles.
export type OdoUnit = 'km' | 'mi';
export const odoUnit = (u?: string | null): OdoUnit => (u === 'mi' ? 'mi' : 'km');
export const odoUnitLabel = (u?: string | null) => (odoUnit(u) === 'mi' ? 'ميل' : 'كم');
/** «85,000 ميل» — or "" when there is no reading. */
export const formatOdometer = (reading?: number | string | null, unit?: string | null) => {
    const n = typeof reading === 'string' ? parseInt(reading.replace(/[^\d]/g, ''), 10) : reading;
    return n && n > 0 ? `${n.toLocaleString('en-US')} ${odoUnitLabel(unit)}` : '';
};
