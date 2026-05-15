/**
 * useDelayedBoolean — V9 port of emdash's `use-delay-boolean` debounce-spinner hook.
 *
 * Returns `true` ONLY after `value === true` has persisted for `delayMs`
 * milliseconds. The instant `value` flips back to `false` the hook returns
 * `false` again — there is no trailing decay. The timer is cleared on
 * unmount and whenever `value` or `delayMs` change.
 *
 * USAGE
 *   const showSpinner = useDelayedBoolean(isBootstrapping, 500);
 *
 * RATIONALE
 *   Used by `AgentStatusTail` to suppress spinner flashes on fast paths.
 *   Operations that resolve in <500 ms never trip the timer, so the UI
 *   stays calm. Operations that take longer get a smooth, late-arriving
 *   spinner.
 *
 * IMPLEMENTATION
 *   `setTimeout` (not `requestAnimationFrame`) — we want wall-clock
 *   debouncing, not frame-rate-coupled debouncing. rAF would pause when
 *   the tab is backgrounded, which is the opposite of what we want here.
 *
 * IMMUTABILITY
 *   Pure functional hook — no shared mutable state. Each call owns its
 *   own `timer` handle inside the effect closure.
 */

import { useEffect, useState } from "react";

export function useDelayedBoolean(
  value: boolean,
  delayMs: number = 500,
): boolean {
  const [delayed, setDelayed] = useState<boolean>(false);

  useEffect(() => {
    // On false: drop to false immediately (delay = 0).
    // On true: arm a timer that flips to true after `delayMs`.
    const delay = value ? delayMs : 0;
    const timer = setTimeout(() => setDelayed(value), delay);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return delayed;
}
