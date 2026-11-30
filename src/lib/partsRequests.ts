// Spare-parts branch: its requests for parts that are not in stock (table parts_requests,
// migration 20261202) and the helpers its screens share.

/** The spare-parts branch is recognised by its name («فرع قطع الغيار»), like «القطاع». */
export const isPartsBranchName = (name?: string | null) => !!name && name.includes("قطع");

export const PRIORITIES = ["عاجل", "متوسط", "مؤجل"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const STATUSES = ["بانتظار التوفر", "نبحث عن مورد", "تم التواصل", "تم التسليم", "ملغى"] as const;
export type RequestStatus = (typeof STATUSES)[number];
/** Still being followed up (counted as open, shown by default). */
export const isOpenStatus = (s: string) => s !== "تم التسليم" && s !== "ملغى";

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
