import type { InjectionKey, Ref } from 'vue'

/**
 * True inside the mobile screen of one apartado: there the screen brings the
 * title, so the block shows only its content.
 */
export const BARE_BLOCK: InjectionKey<boolean> = Symbol('settings-bare-block')

/** The apartado the desktop page shows. The others stay mounted, with what was being written in them. */
export const OPEN_BLOCK: InjectionKey<Readonly<Ref<string>>> = Symbol('settings-open-block')
