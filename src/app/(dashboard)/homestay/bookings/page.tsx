"use client";

import * as React from "react";
import { HostBookingsView } from "@/components/owner/host-bookings-view";

export default function HomestayBookingsPage() {
  return (
    <React.Suspense fallback={null}>
      <HostBookingsView propertyType="homestay" />
    </React.Suspense>
  );
}
