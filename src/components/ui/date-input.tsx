"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface DateInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> {
  className?: string;
}

/**
 * Mobile-safe native date input styled consistently across iPhone Safari and Chrome.
 *
 * Uses `block w-full min-w-0 max-w-full appearance-none box-border` so WebKit/Safari
 * never expands the input past its grid column at 375px viewport width.
 * Always place inside a `min-w-0` grid/flex cell when rendering two side by side.
 */
export const DateInput = React.forwardRef<HTMLInputElement, DateInputProps>(
  ({ className, ...props }, ref) => {
    return (
      <input
        ref={ref}
        type="date"
        className={cn(
          "block w-full min-w-0 max-w-full box-border appearance-none h-11 px-2.5 sm:px-3 text-xs sm:text-sm font-medium text-neutral-900 bg-white border border-neutral-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-black",
          className
        )}
        {...props}
      />
    );
  }
);

DateInput.displayName = "DateInput";
