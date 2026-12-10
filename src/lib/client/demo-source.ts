/**
 * Demo-mode guard for the sync client path.
 *
 * Demo is code-generated and global. It never opens a per-user
 * cache/outbox or talks to the server. Mutations remain local to the
 * isolated demo cache so visitors can explore the interface.
 */

import { isDemoMode } from "../../scripts/demo-mode";

/**
 * True whenever demo mode is active, independently of the sync rollout flag.
 */
export function isReadOnlyDemoActive(): boolean {
  return isDemoMode();
}
