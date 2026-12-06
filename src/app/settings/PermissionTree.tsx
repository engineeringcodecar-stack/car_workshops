"use client";

// الصلاحيات: every tab in the sidebar's order, grouped by section, with the actions inside it
// indented under it. A tab is a page key (allowed_pages); an action a permission key. Unticking a
// tab clears its actions. Only Owner/Admin change actions (the server ignores them from others).
import { ChevronDown, Wand2 } from "lucide-react";
import { useState } from "react";
import { PERMISSION_TREE, ROLE_TEMPLATES } from "@/lib/permissions";

const ROLE_NAMES: Record<string, string> = { Receptionist: "موظف استقبال", Supervisor: "مشرف", BranchManager: "مدير فرع", Technician: "فني" };

// Tabs only the owner or the admin hands out (the server keeps them as they were otherwise).
const OWNER_ONLY_TABS = ["hr", "oversight"];

export default function PermissionTree({ pages, permissions, role, canEditActions, onChange }: {
    /** canEditActions: Owner/Admin. Others change tabs only, and not the owner-only ones. */
    pages: string[]; permissions: string[]; role: string; canEditActions: boolean;
    onChange: (pages: string[], permissions: string[]) => void;
}) {
    const [open, setOpen] = useState<Record<string, boolean>>({});
    const template = ROLE_TEMPLATES[role];
    const togglePage = (page: string, actions: string[], on: boolean) => onChange(
        on ? [...new Set([...pages, page])] : pages.filter(p => p !== page),
        on ? permissions : permissions.filter(k => !actions.includes(k)),
    );
    const toggleAction = (key: string, on: boolean) => onChange(pages, on ? [...new Set([...permissions, key])] : permissions.filter(k => k !== key));
    const sectionKeys = (i: number) => PERMISSION_TREE[i].pages;
    const setSection = (i: number, on: boolean) => {
        const tabs = sectionKeys(i);
        const tabKeys = tabs.map(t => t.page).filter(p => canEditActions || !OWNER_ONLY_TABS.includes(p)), actionKeys = tabs.flatMap(t => t.actions.map(a => a.key));
        onChange(
            on ? [...new Set([...pages, ...tabKeys])] : pages.filter(p => !tabKeys.includes(p)),
            on ? (canEditActions ? [...new Set([...permissions, ...actionKeys])] : permissions) : permissions.filter(k => !actionKeys.includes(k)),
        );
    };

    return (
        <div className="space-y-2 text-xs">
            {template && canEditActions && (
                <button type="button" onClick={() => onChange([...template.pages], [...template.permissions])}
                    className="w-full flex items-center justify-center gap-2 p-2.5 rounded-xl border border-dashed border-cyan-500/40 text-cyan-400 hover:bg-cyan-500/10 font-bold">
                    <Wand2 size={14} /> تعبئة صلاحيات «{ROLE_NAMES[role] || role}» الافتراضية
                </button>
            )}
            {PERMISSION_TREE.map((section, i) => {
                const tabs = section.pages;
                const ticked = tabs.filter(t => pages.includes(t.page)).length;
                const isOpen = open[section.title] ?? ticked > 0;
                return (
                    <div key={section.title} className="rounded-xl border border-border/60 bg-card/30 overflow-hidden">
                        <div className="flex items-center gap-2 px-3 py-2 bg-muted/30">
                            <input type="checkbox" aria-label={`كل ${section.title}`} checked={ticked === tabs.length} ref={el => { if (el) el.indeterminate = ticked > 0 && ticked < tabs.length; }}
                                onChange={e => setSection(i, e.target.checked)} className="accent-cyan-500 w-4 h-4 rounded cursor-pointer" />
                            <button type="button" onClick={() => setOpen(o => ({ ...o, [section.title]: !isOpen }))} className="flex-1 flex items-center justify-between font-bold text-foreground text-sm">
                                <span>{section.title} <span className="text-muted-foreground font-normal text-xs">({ticked} من {tabs.length})</span></span>
                                <ChevronDown size={16} className={`transition-transform ${isOpen ? "rotate-180" : ""}`} />
                            </button>
                        </div>
                        {isOpen && <div className="p-2 space-y-1.5">
                            {tabs.map(t => {
                                const on = pages.includes(t.page);
                                const locked = !canEditActions && OWNER_ONLY_TABS.includes(t.page);
                                return (
                                    <div key={t.page} className={`rounded-lg border ${on ? "border-cyan-500/30 bg-cyan-500/5" : "border-border/50"}`}>
                                        <label className="flex items-center gap-2 p-2 cursor-pointer">
                                            <input type="checkbox" checked={on} disabled={locked} onChange={e => togglePage(t.page, t.actions.map(a => a.key), e.target.checked)} className="accent-cyan-500 w-4 h-4 rounded cursor-pointer disabled:opacity-50" />
                                            <span className="font-bold text-foreground">{t.label}</span>
                                            {locked && <span className="text-muted-foreground">(المالك بس)</span>}
                                            {t.actions.length > 0 && <span className="text-muted-foreground">({t.actions.filter(a => permissions.includes(a.key)).length} من {t.actions.length} صلاحيات)</span>}
                                        </label>
                                        {t.actions.length > 0 && (
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pr-8 pl-2 pb-2">
                                                {t.actions.map(a => (
                                                    <label key={a.key} className={`flex items-start gap-2 p-2 rounded-lg border border-border/40 ${on && canEditActions ? "cursor-pointer bg-card/40" : "opacity-50 cursor-not-allowed"}`}>
                                                        <input type="checkbox" disabled={!on || !canEditActions} checked={permissions.includes(a.key)} onChange={e => toggleAction(a.key, e.target.checked)} className="accent-amber-500 w-4 h-4 rounded mt-0.5" />
                                                        <span><span className="block text-foreground font-medium">{a.label}</span>{a.hint && <span className="text-muted-foreground">{a.hint}</span>}</span>
                                                    </label>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>}
                    </div>
                );
            })}
            {!canEditActions && <p className="text-muted-foreground">الصلاحيات داخل التبويبات يحددها المالك أو المدير.</p>}
        </div>
    );
}
