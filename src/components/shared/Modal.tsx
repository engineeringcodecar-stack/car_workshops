"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";

interface ModalProps {
    isOpen: boolean;
    onClose: () => void;
    title: string;
    children: React.ReactNode;
    size?: "sm" | "md" | "lg";
    /** Actions (save, add…) pinned under the scrolling content, so they stay on screen. */
    footer?: React.ReactNode;
}

/**
 * The app's window: theme colours (bg-card, border-border; works in light mode), at most 90% of
 * the screen's height with the title fixed on top, the content scrolling and `footer` fixed at the
 * bottom. Under 640px it is a bottom sheet: full width, rounded top corners, clear of the phone's
 * bottom inset, and its fields use 16px text so iOS does not zoom in (.modal-panel in globals.css).
 */
export function Modal({ isOpen, onClose, title, children, size = "md", footer }: ModalProps) {
    const overlayRef = useRef<HTMLDivElement>(null);

    // Escape is handled by EscapeCloser (it asks first when something was typed here).

    // The page behind does not scroll while the window is open.
    useEffect(() => {
        if (!isOpen) return;
        const prev = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => { document.body.style.overflow = prev; };
    }, [isOpen]);

    if (!isOpen) return null;

    const widthClass = size === "sm" ? "sm:max-w-sm" : size === "lg" ? "sm:max-w-2xl" : "sm:max-w-lg";

    return (
        <div
            ref={overlayRef}
            className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center sm:p-4"
            style={{ background: "rgba(0,0,0,0.6)", backdropFilter: "blur(6px)" }}
            onClick={(e) => { if (e.target === overlayRef.current) onClose(); }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label={title}
                className={`modal-panel w-full ${widthClass} max-h-[90dvh] flex flex-col bg-card text-card-foreground border border-border border-b-0 sm:border-b rounded-t-2xl sm:rounded-2xl shadow-2xl`}
            >
                {/* Header: stays on top */}
                <div className="shrink-0 flex items-center justify-between gap-3 px-5 py-4 border-b border-border">
                    <h2 className="font-display font-bold text-foreground text-lg truncate">{title}</h2>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="إغلاق"
                        className="shrink-0 w-9 h-9 rounded-lg flex items-center justify-center text-rose-500 hover:text-rose-400 hover:bg-rose-500/15 transition-colors"
                    >
                        <X size={18} />
                    </button>
                </div>
                {/* Body: the only part that scrolls */}
                <div className={`flex-1 min-h-0 overflow-y-auto overscroll-contain p-5 ${footer ? "" : "modal-safe-bottom"}`}>{children}</div>
                {/* Footer: stays at the bottom */}
                {footer && <div className="shrink-0 px-5 pt-3 border-t border-border bg-card modal-safe-bottom">{footer}</div>}
            </div>
        </div>
    );
}

/* ════════════════════════════════════════════
   REUSABLE FORM FIELD HELPERS
   ════════════════════════════════════════════ */

interface FieldProps {
    label: string;
    children: React.ReactNode;
}

export function Field({ label, children }: FieldProps) {
    return (
        <div>
            <label className="block text-xs text-emerald-500 font-display mb-1.5">{label}</label>
            {children}
        </div>
    );
}

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {}
export function Input(props: InputProps) {
    return (
        <input
            {...props}
            className={`input-field text-sm ${props.className ?? ""}`}
        />
    );
}

interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
    options: { value: string; label: string }[];
}
export function Select({ options, ...props }: SelectProps) {
    return (
        <select {...props} className={`input-field text-sm ${props.className ?? ""}`}>
            {options.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
            ))}
        </select>
    );
}

/* ════════════════════════════════════════════
   DELETE CONFIRMATION DIALOG
   ════════════════════════════════════════════ */
interface ConfirmDeleteProps {
    isOpen: boolean;
    onClose: () => void;
    onConfirm: () => void;
    itemName?: string;
    title?: string;
    description?: string;
    btnDelete?: string;
    btnCancel?: string;
}

export function ConfirmDelete({ isOpen, onClose, onConfirm, itemName, title = "تأكيد الحذف", description = "هل أنت متأكد من الحذف؟ لا يمكن التراجع عن هذا الإجراء.", btnDelete = "حذف", btnCancel = "إلغاء" }: ConfirmDeleteProps) {
    return (
        <Modal isOpen={isOpen} onClose={onClose} title={title} size="sm">
            <p className="text-muted-foreground text-sm mb-6">
                {itemName ? (
                    <>
                        {title}{" "}<strong className="text-foreground">«{itemName}»</strong>؟ <br/>
                        {description}
                    </>
                ) : (
                    description
                )}
            </p>
            <div className="flex gap-3">
                <button onClick={onConfirm} className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold font-display text-sm transition-colors">
                    {btnDelete}
                </button>
                <button onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-muted hover:bg-muted/80 border border-border text-foreground font-display text-sm transition-colors">
                    {btnCancel}
                </button>
            </div>
        </Modal>
    );
}
