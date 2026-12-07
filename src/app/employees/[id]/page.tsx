"use client";

import { useParams } from "next/navigation";
import EmployeeProfileView from "@/components/employees/EmployeeProfileView";

export default function EmployeeProfilePage() {
    const { id } = useParams<{ id: string }>();
    return <EmployeeProfileView id={id} />;
}
