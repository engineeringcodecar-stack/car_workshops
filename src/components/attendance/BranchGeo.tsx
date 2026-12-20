"use client";

// The branch's location for «دوامي» (Owner/Admin, in الإعدادات → الفروع): latitude, longitude and the
// allowed radius. Saved on its own (geo_* columns only), so the existing branch edit is unchanged.
// Shown only once the attendance migration is on the database (the row has geo_radius_m).
import { useState } from "react";
import { Crosshair, Loader2, MapPinned } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Modal } from "@/components/shared/Modal";
import { showError, showSuccess } from "@/lib/alerts";
import { arNum, dbMessage } from "@/lib/attendance";

type Geo = { id: string; name: string; geo_lat?: number | null; geo_lng?: number | null; geo_radius_m?: number | null };
const inputCls = "w-full px-3 py-2.5 rounded-xl bg-background border border-border text-foreground text-base font-mono focus:outline-none focus:border-rose-500";

/** A small line under the branch («الموقع: محدد · ٣٠٠ م») and its editor. */
export default function BranchGeo({ branch, onSaved }: { branch: Geo; onSaved: () => void }) {
    const [open, setOpen] = useState(false);
    const [lat, setLat] = useState("");
    const [lng, setLng] = useState("");
    const [radius, setRadius] = useState("");
    const [busy, setBusy] = useState<"" | "locating" | "saving">("");
    if (!("geo_radius_m" in branch)) return null;
    const has = branch.geo_lat != null && branch.geo_lng != null;

    const openEditor = () => {
        setLat(branch.geo_lat != null ? String(branch.geo_lat) : "");
        setLng(branch.geo_lng != null ? String(branch.geo_lng) : "");
        setRadius(String(branch.geo_radius_m ?? 300));
        setOpen(true);
    };
    const useMine = () => {
        if (!navigator.geolocation) { showError("ما ينفع", "المتصفح ما يدعم تحديد الموقع."); return; }
        setBusy("locating");
        navigator.geolocation.getCurrentPosition(
            p => { setLat(p.coords.latitude.toFixed(6)); setLng(p.coords.longitude.toFixed(6)); setBusy(""); },
            e => { setBusy(""); showError("تعذّر تحديد الموقع", e.message); },
            { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    };
    const nLat = lat.trim() === "" ? null : Number(lat), nLng = lng.trim() === "" ? null : Number(lng), nRad = Number(radius);
    const valid = (nLat === null) === (nLng === null)
        && (nLat === null || (isFinite(nLat) && Math.abs(nLat) <= 90 && isFinite(nLng!) && Math.abs(nLng!) <= 180))
        && isFinite(nRad) && nRad >= 20 && nRad <= 5000;
    const save = async () => {
        setBusy("saving");
        const { error } = await (supabase as any).from("branches").update({ geo_lat: nLat, geo_lng: nLng, geo_radius_m: Math.round(nRad) }).eq("id", branch.id);
        setBusy("");
        if (error) { showError("ما انحفظ الموقع", dbMessage(error)); return; }
        showSuccess("انحفظ", `موقع فرع «${branch.name}».`);
        setOpen(false);
        onSaved();
    };

    return <>
        <button type="button" onClick={openEditor} className={`mt-1 text-[11px] font-bold flex items-center gap-1 ${has ? "text-emerald-500" : "text-amber-500"}`}>
            <MapPinned size={12} /> {has ? `موقع الدوام: محدد · ${arNum(Number(branch.geo_radius_m ?? 300))} م` : "موقع الدوام: غير محدد (الدخول بدون فحص)"}
        </button>
        {open && (
            <Modal isOpen onClose={() => setOpen(false)} title={`موقع فرع ${branch.name}`} size="sm" footer={
                <div className="flex gap-2 pb-3">
                    <button type="button" onClick={save} disabled={!valid || busy !== ""} className="flex-1 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold disabled:opacity-50 flex items-center justify-center gap-2">
                        {busy === "saving" && <Loader2 size={16} className="animate-spin" />} حفظ
                    </button>
                    <button type="button" onClick={() => setOpen(false)} className="px-5 py-3 rounded-xl bg-muted border border-border font-bold">رجوع</button>
                </div>
            }>
                <div className="space-y-4" dir="rtl">
                    <p className="text-xs text-muted-foreground">الموظف يبدأ دوامه بس إذا كان ضمن هذا المدى من الموقع. إذا تركت الإحداثيات فارغة، الفرع يدخل بدون فحص موقع.</p>
                    <div className="grid grid-cols-2 gap-3">
                        <label className="text-sm font-bold space-y-1">خط العرض<input dir="ltr" inputMode="decimal" value={lat} onChange={e => setLat(e.target.value)} className={inputCls} placeholder="31.8266" /></label>
                        <label className="text-sm font-bold space-y-1">خط الطول<input dir="ltr" inputMode="decimal" value={lng} onChange={e => setLng(e.target.value)} className={inputCls} placeholder="47.1598" /></label>
                    </div>
                    <button type="button" onClick={useMine} disabled={busy !== ""} className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                        {busy === "locating" ? <Loader2 size={16} className="animate-spin" /> : <Crosshair size={16} />} استخدم موقعي الحالي
                    </button>
                    <label className="block text-sm font-bold space-y-1">المدى المسموح (متر)<input dir="ltr" inputMode="numeric" value={radius} onChange={e => setRadius(e.target.value)} className={inputCls} /></label>
                    {!valid && <p className="text-xs font-bold text-rose-500">تأكد من الإحداثيات (الاثنين أو لا شي) والمدى بين ٢٠ و٥٠٠٠ متر.</p>}
                    {nLat !== null && nLng !== null && valid && (
                        <a href={`https://www.google.com/maps?q=${nLat},${nLng}`} target="_blank" rel="noreferrer" className="block text-xs text-blue-500 underline">افتح الموقع على الخريطة</a>
                    )}
                </div>
            </Modal>
        )}
    </>;
}
