"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type BaseButtonProps = React.ComponentProps<typeof Button>;

export interface SubmitButtonProps extends BaseButtonProps {
  isLoading: boolean;
  isSlow?: boolean;
  loadingLabel?: string;
  slowLabel?: string;
  icon?: React.ReactNode;
}

/**
 * Shared submit button with consistent lucide-react spinner, aria-busy,
 * disabled state, and 8-second slow-connection message.
 */
export function SubmitButton({
  isLoading,
  isSlow = false,
  loadingLabel = "Sending...",
  slowLabel = "Still sending... please wait",
  icon,
  children,
  disabled,
  className,
  ...props
}: SubmitButtonProps) {
  const activeLabel = isSlow ? slowLabel : loadingLabel;

  return (
    <Button
      {...props}
      disabled={Boolean(disabled) || isLoading}
      aria-busy={isLoading}
      className={cn("inline-flex items-center justify-center gap-1.5", className)}
    >
      {isLoading ? (
        <>
          <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
          <span className="whitespace-nowrap">{activeLabel}</span>
        </>
      ) : (
        <>
          {icon}
          {children}
        </>
      )}
    </Button>
  );
}
