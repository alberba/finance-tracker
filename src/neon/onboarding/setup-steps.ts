import type { Component, InjectionKey, ShallowRef } from 'vue'

import SetupAccounts from './steps/SetupAccounts.vue'
import SetupCategories from './steps/SetupCategories.vue'
import SetupDone from './steps/SetupDone.vue'
import SetupInvestment from './steps/SetupInvestment.vue'
import SetupPreferences from './steps/SetupPreferences.vue'
import SetupRecurring from './steps/SetupRecurring.vue'
import SetupStart from './steps/SetupStart.vue'

/** What the step on screen asks before «Siguiente»: true when it holds the user there, saying why. */
export const SETUP_HOLD: InjectionKey<ShallowRef<(() => boolean) | null>> = Symbol('setup-hold')

/** One screen of the setup wizard, in order: the index is the stored step. */
export interface SetupStep {
  /** The name in the list of steps; «Cómo empiezas» has none, it is the door. */
  name: string
  title: string
  lede: string
  optional: boolean
  component: Component
}

export const SETUP_STEPS: readonly SetupStep[] = [
  {
    name: '',
    title: 'Te damos la bienvenida',
    lede: 'Prepara tu moneda, tus cuentas y lo que se repite cada mes.',
    optional: false,
    component: SetupStart,
  },
  {
    name: 'Moneda y tema',
    title: 'Moneda y tema',
    lede: 'Los puedes cambiar después en Configuración.',
    optional: false,
    component: SetupPreferences,
  },
  {
    name: 'Cuentas',
    title: 'Tus cuentas',
    lede: 'Con una basta para empezar; marca como liquidez el dinero disponible ya.',
    optional: false,
    component: SetupAccounts,
  },
  {
    name: 'Ingresos y gastos fijos',
    title: 'Ingresos y gastos fijos',
    lede: 'Cuando toquen, los verás en «Por confirmar».',
    optional: true,
    component: SetupRecurring,
  },
  {
    name: '¿Inviertes?',
    title: '¿Inviertes?',
    lede: 'Llévalas a mano o conecta el servicio donde las tienes.',
    optional: true,
    component: SetupInvestment,
  },
  {
    name: 'Categorías',
    title: 'Categorías',
    lede: 'Quita las que no uses y añade las que te falten.',
    optional: true,
    component: SetupCategories,
  },
  {
    name: 'Listo',
    title: 'Listo',
    lede: 'Todo se puede cambiar en Configuración.',
    optional: false,
    component: SetupDone,
  },
]
