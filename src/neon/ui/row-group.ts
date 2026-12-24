import {
  defineComponent,
  Fragment,
  getCurrentInstance,
  getTransitionRawChildren,
  h,
  resolveTransitionHooks,
  setTransitionHooks,
  useTransitionState,
  type VNode,
} from 'vue'

import { rowEnter, rowLeave } from './row-motion'

/**
 * Keyed rows that open and fold their room (row-motion.ts), for lists of any
 * length. Vue's `<TransitionGroup>` does the same but measures every row on
 * each render in case one has to glide to its new place, which these never do,
 * and with hundreds of rows that blocks the page for seconds.
 */
export const RowGroup = defineComponent({
  name: 'RowGroup',
  setup(_, { slots }) {
    const instance = getCurrentInstance()!
    const state = useTransitionState()
    const motion = { onEnter: rowEnter, onLeave: rowLeave }
    return () => {
      const rows: VNode[] = getTransitionRawChildren(slots.default?.() ?? [])
      for (const row of rows)
        setTransitionHooks(row, resolveTransitionHooks(row, motion, state, instance))
      return h(Fragment, null, rows)
    }
  },
})
