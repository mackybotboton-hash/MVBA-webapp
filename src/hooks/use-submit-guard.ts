"use client";

import * as React from "react";

export interface UseSubmitGuardOptions {
  /** Milliseconds before `isSlow` flips to true (default: 8000ms). */
  slowAfterMs?: number;
}

export interface RunSubmitOptions {
  /**
   * When true and the callback returns `true`, keep `isSubmitting` locked
   * until the component unmounts or `reset()` is called (ideal when a modal
   * closes or the router navigates away after success).
   */
  keepLockedOnSuccess?: boolean;
}

/**
 * Shared double-submit guard with automatic 8-second slow-network notice
 * and guaranteed cleanup via try/finally.
 */
export function useSubmitGuard(options: UseSubmitGuardOptions = {}) {
  const { slowAfterMs = 8000 } = options;

  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [isSlow, setIsSlow] = React.useState(false);

  // Synchronous ref lock prevents millisecond double-taps before React re-renders
  const inFlightRef = React.useRef(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = React.useRef(true);

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  const reset = React.useCallback(() => {
    clearTimer();
    inFlightRef.current = false;
    if (mountedRef.current) {
      setIsSubmitting(false);
      setIsSlow(false);
    }
  }, [clearTimer]);

  const run = React.useCallback(
    async (
      task: () => Promise<boolean | void>,
      runOptions: RunSubmitOptions = {}
    ): Promise<boolean> => {
      if (inFlightRef.current) return false;

      inFlightRef.current = true;
      setIsSubmitting(true);
      setIsSlow(false);
      clearTimer();

      timerRef.current = setTimeout(() => {
        if (mountedRef.current && inFlightRef.current) {
          setIsSlow(true);
        }
      }, slowAfterMs);

      let succeeded = false;
      try {
        const result = await task();
        succeeded = result === true;
        return succeeded;
      } finally {
        clearTimer();
        const shouldStayLocked =
          succeeded && Boolean(runOptions.keepLockedOnSuccess);

        if (!shouldStayLocked) {
          inFlightRef.current = false;
          if (mountedRef.current) {
            setIsSubmitting(false);
            setIsSlow(false);
          }
        } else if (mountedRef.current) {
          setIsSlow(false);
        }
      }
    },
    [clearTimer, slowAfterMs]
  );

  return { isSubmitting, isSlow, run, reset };
}
