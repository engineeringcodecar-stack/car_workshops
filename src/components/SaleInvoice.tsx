"use client";

/* eslint-disable @typescript-eslint/no-explicit-any -- the payload is free-form JSON */
// Product-sale ("بيع منتج") invoice — sales have no inspection/work sheet, so the generic
// PrintableInspectionReport would print blank. This mirrors the invoice in SaleForm.
export default function SaleInvoice({ report }: { report: any }) {
    const num = (v: any) => parseFloat(String(v ?? '').replace(/[^\d.]/g, '')) || 0;
    const fmt = (n: number) => n.toLocaleString('en-US');
    const payload = Array.isArray(report.selected_services) ? report.selected_services[0] : report.selected_services;
    const branch = Array.isArray(report.branches) ? report.branches[0] : report.branches;
    const products = Array.isArray(payload?.products) ? payload.products : [];
    const pricing = payload?.pricing || {};
    const subtotal = products.reduce((s: number, p: any) => s + num(p.qty) * num(p.price), 0);
    const grand = num(pricing.grandTotal) || subtotal || num(report.total_price);
    const discount = num(pricing.discount);
    const received = num(pricing.amountReceived);
    const net = grand - discount;

    const d = new Date(report.created_at);
    const pad = (n: number) => String(n).padStart(2, '0');
    const dateStr = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
    let hh = d.getHours(); const mm = pad(d.getMinutes()); const ap = hh >= 12 ? 'م' : 'ص'; hh = hh % 12 || 12;
    const timeStr = `${hh}:${mm} ${ap}`;

    const ACCENT = '#b91c1c', INK = '#111827', MUTED = '#6b7280', LINE = '#e5e7eb';
    const exact = { WebkitPrintColorAdjust: 'exact', printColorAdjust: 'exact' } as React.CSSProperties;

    const totalRow = (label: string, value: number, strong?: boolean) => (
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '7px 4px', fontSize: 14, color: strong ? INK : MUTED }}>
            <span>{label}</span>
            <span style={{ fontWeight: strong ? 800 : 700 }} dir="ltr">{fmt(value)} د.ع</span>
        </div>
    );

    return (
        <div style={{ fontFamily: "'IBM Plex Sans Arabic', sans-serif", width: '100%', background: '#fff', color: INK, direction: 'rtl', padding: '36px 40px', ...exact }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 18, borderBottom: `3px solid ${ACCENT}` }}>
                <div>
                    <div style={{ fontSize: 30, fontWeight: 900, letterSpacing: '-0.5px' }}>هندسة السيارات</div>
                    <div style={{ fontSize: 13, color: MUTED, marginTop: 4 }}>مركز صيانة وخدمات السيارات{branch?.name ? ` — فرع ${branch.name}` : ''}</div>
                </div>
                <div style={{ textAlign: 'left' }}>
                    <div style={{ display: 'inline-block', background: ACCENT, color: '#fff', fontWeight: 800, fontSize: 14, padding: '6px 16px', borderRadius: 8, ...exact }}>{payload?.is_parts ? 'فاتورة بيع قطع غيار' : 'فاتورة بيع منتج'}</div>
                    <div style={{ fontSize: 13, marginTop: 10, color: MUTED }}>رقم الفاتورة: <span style={{ color: INK, fontWeight: 800 }}>#{report.report_number}</span></div>
                    <div style={{ fontSize: 13, color: MUTED }}>التاريخ: <span style={{ color: INK, fontWeight: 700 }}>{dateStr}</span> — {timeStr}</div>
                </div>
            </div>

            {/* Customer */}
            <div style={{ border: `1px solid ${LINE}`, borderRadius: 10, padding: '12px 16px', background: '#fafafa', margin: '22px 0', ...exact }}>
                <div style={{ fontSize: 11, color: MUTED, marginBottom: 4 }}>العميل</div>
                <div style={{ fontSize: 15, fontWeight: 800 }}>
                    {payload?.customerName || 'عميل نقدي'}
                    {payload?.customerPhone ? <span style={{ fontSize: 13, color: MUTED, fontWeight: 600, marginRight: 10 }} dir="ltr">{payload.customerPhone}</span> : null}
                </div>
                {(payload?.carMake || payload?.carModel || payload?.engineSize) && (
                    <div style={{ fontSize: 13, color: INK, marginTop: 6 }}>
                        السيارة: <b>{[payload.carMake, payload.carModel].filter(Boolean).join(' ') || '—'}</b>
                        {payload.engineSize ? <> — المحرك: <b>{payload.engineSize}</b></> : null}
                    </div>
                )}
                {(payload?.receptionistName || payload?.accountantName) && (
                    <div style={{ fontSize: 12, color: MUTED, marginTop: 4 }}>
                        {payload.receptionistName ? <>الاستقبال: <b style={{ color: INK }}>{payload.receptionistName}</b></> : null}
                        {payload.receptionistName && payload.accountantName ? ' — ' : ''}
                        {payload.accountantName ? <>المحاسب: <b style={{ color: INK }}>{payload.accountantName}</b></> : null}
                    </div>
                )}
            </div>

            {/* Products */}
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                <thead>
                    <tr style={{ background: INK, color: '#fff', ...exact }}>
                        <th style={{ padding: '11px 12px', textAlign: 'center', width: 40, fontWeight: 700 }}>#</th>
                        <th style={{ padding: '11px 12px', textAlign: 'right', fontWeight: 700 }}>المنتج</th>
                        <th style={{ padding: '11px 12px', textAlign: 'center', width: 70, fontWeight: 700 }}>الكمية</th>
                        <th style={{ padding: '11px 12px', textAlign: 'center', width: 120, fontWeight: 700 }}>السعر المفرد</th>
                        <th style={{ padding: '11px 12px', textAlign: 'center', width: 130, fontWeight: 700 }}>الإجمالي</th>
                    </tr>
                </thead>
                <tbody>
                    {products.length === 0 && (
                        <tr><td colSpan={5} style={{ padding: 18, textAlign: 'center', color: MUTED, border: `1px solid ${LINE}` }}>لا توجد منتجات</td></tr>
                    )}
                    {products.map((p: any, i: number) => {
                        const q = num(p.qty), pr = num(p.price);
                        return (
                            <tr key={i} style={{ background: i % 2 ? '#f9fafb' : '#fff', ...exact }}>
                                <td style={{ padding: '10px 12px', textAlign: 'center', color: MUTED, borderBottom: `1px solid ${LINE}` }}>{i + 1}</td>
                                <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 600, borderBottom: `1px solid ${LINE}` }}>{p.name}</td>
                                <td style={{ padding: '10px 12px', textAlign: 'center', borderBottom: `1px solid ${LINE}` }} dir="ltr">{fmt(q)}</td>
                                <td style={{ padding: '10px 12px', textAlign: 'center', borderBottom: `1px solid ${LINE}` }} dir={pr > 0 ? "ltr" : "rtl"}>{pr > 0 ? fmt(pr) : (p.freeReason || "هدية")}</td>
                                <td style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 800, borderBottom: `1px solid ${LINE}` }} dir={pr > 0 ? "ltr" : "rtl"}>{pr > 0 ? fmt(q * pr) : (p.freeReason || "هدية")}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>

            {/* Totals */}
            <div style={{ display: 'flex', justifyContent: 'flex-start', marginTop: 22 }}>
                <div style={{ width: 320 }}>
                    {discount > 0 && totalRow("المجموع الفرعي", grand)}
                    {discount > 0 && totalRow("الخصم", -discount)}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: ACCENT, color: '#fff', padding: '12px 16px', borderRadius: 10, marginTop: 8, ...exact }}>
                        <span style={{ fontWeight: 800, fontSize: 15 }}>الإجمالي الكلي</span>
                        <span style={{ fontWeight: 900, fontSize: 19 }} dir="ltr">{fmt(net)} د.ع</span>
                    </div>
                    {received > 0 && totalRow("الواصل", received)}
                    {received > 0 && net - received !== 0 && totalRow("المتبقي", net - received, true)}
                </div>
            </div>

            {/* Footer */}
            <div style={{ marginTop: 44, paddingTop: 16, borderTop: `1px solid ${LINE}`, textAlign: 'center', color: MUTED, fontSize: 12 }}>
                شكراً لتعاملكم معنا — هندسة السيارات
            </div>
        </div>
    );
}
