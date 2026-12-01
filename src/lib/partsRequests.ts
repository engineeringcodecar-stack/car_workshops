// Spare-parts branch: its requests for parts that are not in stock (table parts_requests,
// migration 20261202) and the helpers its screens share.

/** The spare-parts branch is recognised by its name («فرع قطع الغيار»), like «القطاع». */
export const isPartsBranchName = (name?: string | null) => !!name && name.includes("قطع");

export const PRIORITIES = ["عاجل", "متوسط", "عادي"] as const;
export type Priority = (typeof PRIORITIES)[number];
/** Sort order of the list: urgent first. */
export const PRIORITY_RANK: Record<string, number> = { "عاجل": 0, "متوسط": 1, "عادي": 2 };

/** The follow-up steps (20261204), then the two ways out. */
export const FLOW = ["تحتاج طلب", "انطلبت من المورد", "وصلت", "تم التبليغ", "مكتمل"] as const;
export const STATUSES = [...FLOW, "مؤجل", "ملغى"] as const;
export type RequestStatus = (typeof STATUSES)[number];
/** Still being followed up (counted as open, shown by default). */
export const isOpenStatus = (s: string) => s !== "مكتمل" && s !== "ملغى";

/** The one button on a request card: the step that comes next. */
export const NEXT_STEP: Partial<Record<RequestStatus, { to: RequestStatus; label: string }>> = {
    "تحتاج طلب": { to: "انطلبت من المورد", label: "تم الطلب من المورد" },
    "انطلبت من المورد": { to: "وصلت", label: "وصلت القطعة" },
    "وصلت": { to: "تم التبليغ", label: "تبليغ الزبون" },
    "تم التبليغ": { to: "مكتمل", label: "تم التسليم / التركيب" },
    "مؤجل": { to: "تحتاج طلب", label: "استئناف الطلب" },
};

export type PartsRequest = {
    id: string;
    request_number: number;
    branch_id: string;
    part_name: string;
    part_number: string | null;
    inventory_id: string | null;
    quantity: number;
    customer_name: string | null;
    customer_phone: string | null;
    car: string | null;
    priority: Priority;
    status: RequestStatus;
    note: string | null;
    contact_note: string | null;
    contacted_at: string | null;
    contacted_by: string | null;
    ordered_at?: string | null;
    arrived_at?: string | null;
    completed_at?: string | null;
    source_report_id?: string | null;
    created_at: string;
    deleted_at: string | null;
};

export const requestCode = (n: number | string | null | undefined) => `PR-${String(n ?? "").padStart(4, "0")}`;

export type Availability = { kind: "full" | "partial" | "none" | "unlinked"; inStock: number };

/** Live availability of a request from the stock it points to. */
export function availabilityOf(r: Pick<PartsRequest, "inventory_id" | "quantity">, stock: Record<string, number>): Availability {
    if (!r.inventory_id || !(r.inventory_id in stock)) return { kind: "unlinked", inStock: 0 };
    const have = Math.max(0, Number(stock[r.inventory_id]) || 0);
    if (have >= Number(r.quantity)) return { kind: "full", inStock: have };
    return { kind: have > 0 ? "partial" : "none", inStock: have };
}

/** Same part written by different people («ديسكات كامري» / «ديسكات  كامري ») counts as one in the summary. */
export const partKey = (r: Pick<PartsRequest, "inventory_id" | "part_name">) =>
    r.inventory_id ? `inv:${r.inventory_id}` : `name:${r.part_name.trim().replace(/\s+/g, " ").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").toLowerCase()}`;
