"use client";

import * as React from "react";
import { HostBookingsView } from "@/components/owner/host-bookings-view";

export default function ResortBookingsPage() {
  return (
    <React.Suspense fallback={null}>
      <HostBookingsView propertyType="resort" />
    </React.Suspense>
  );
}
