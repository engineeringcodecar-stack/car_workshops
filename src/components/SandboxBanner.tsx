"use client";

export default function SandboxBanner() {
    return (
        <div
            dir="rtl"
            style={{
                position: "fixed",
                top: 0,
                right: 0,
                left: 0,
                zIndex: 60,
                background:
                    "linear-gradient(90deg, #e11d48 0%, #be123c 50%, #e11d48 100%)",
                color: "#fff",
                textAlign: "center",
                fontFamily: "Tajawal, sans-serif",
                fontWeight: 700,
                fontSize: "12px",
                padding: "4px 12px",
                letterSpacing: "0.05em",
                boxShadow: "0 2px 8px rgba(225, 29, 72, 0.4)",
                borderBottom: "1px solid rgba(255,255,255,0.15)",
            }}
        >
            <span style={{ opacity: 0.95 }}>
                نسخة تجريبية (Sandbox) — التعديلات لا تؤثر على الموقع الأصلي · فرع:
                <code
                    style={{
                        marginInlineStart: 6,
                        padding: "0 6px",
                        background: "rgba(0,0,0,0.25)",
                        borderRadius: 4,
                        fontFamily: "monospace",
                    }}
                >
                    claude-sandbox
                </code>
            </span>
        </div>
    );
}
