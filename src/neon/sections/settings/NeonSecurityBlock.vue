<script setup lang="ts">
import { computed } from 'vue'

import { useAccessMethodsSettings } from '../../../composables/useAccessMethodsSettings'
import { useInvitationSettings } from '../../../composables/useInvitationSettings'
import { useSecuritySettings } from '../../../composables/useSecuritySettings'
import { useSessionSettings } from '../../../composables/useSessionSettings'
import { dateInZone, formatShortDate, formatStamp } from '../../../lib/format'
import { accessErrorText } from '../../../lib/client/access-errors'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDisclosure from '../../ui/NeonDisclosure.vue'
import { sessionDevice } from './session-device'
import NeonSettingsBlock from './NeonSettingsBlock.vue'

// Acceso y seguridad: how the user signs in, where they are signed in and, for
// the administrator, who can register. Only with Better Auth sessions.
const { available, admin } = useSecuritySettings()
const methods = useAccessMethodsSettings()
const sessions = useSessionSettings()
const invitations = useInvitationSettings()

const PROVIDERS = [
  { id: 'google', label: 'Google' },
  { id: 'github', label: 'GitHub' },
] as const

const linked = computed(() => methods.accounts.value.map((account) => account.providerId))
const hasPassword = computed(() => linked.value.includes('credential'))

const ROW =
  'border-line grid min-h-16 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-sibling border-t py-item @max-[16rem]:grid-cols-[minmax(0,1fr)] @max-[16rem]:justify-items-start pointer-fine:hover:bg-panel2'
const TITLE = 'min-w-0 truncate text-[16px] font-bold'
const META = 'text-muted min-w-0 truncate text-meta'
const SUBTITLE = 'text-block-title font-sans font-extrabold'

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const localDate = (date: Date) => dateInZone(new Date(date).toISOString(), zone)

/** «hoy», or the day of the last use. */
function lastUse(date: Date): string {
  const day = localDate(date)
  return day === localDate(new Date()) ? 'hoy' : formatShortDate(day)
}

const hasOtherSessions = computed(() =>
  sessions.sessions.value.some((session) => session.id !== sessions.currentId.value),
)

const registration = computed(() => invitations.registration.value)
/** The ones that still admit someone, and the revoked, expired or full. */
const activeInvitations = computed(
  () => registration.value?.invitations.filter((item) => !overReason(item)) ?? [],
)
const pastInvitations = computed(() => registration.value?.invitations.filter(overReason) ?? [])

type Invitation = NonNullable<typeof registration.value>['invitations'][number]

/** Why it no longer admits anyone, or '' while it does. */
function overReason(invitation: Invitation): string {
  if (invitation.revoked) return 'Revocada'
  if (Date.parse(invitation.expiresAt) <= Date.now())
    return `Caducó el ${new Date(invitation.expiresAt).toLocaleDateString('es')}`
  return invitation.uses >= invitation.maxUses ? 'Sin plazas libres' : ''
}

const error = computed(() =>
  accessErrorText(methods.error.value || sessions.error.value || invitations.error.value),
)
</script>

<template>
  <NeonSettingsBlock v-if="available" id="seguridad" title="Acceso y seguridad">
    <p v-if="error" role="alert" class="text-loss text-note">{{ error }}</p>
    <div class="gap-card grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] items-start">
      <div class="grid min-w-0 content-start" data-settings-methods>
        <h3 :class="SUBTITLE">Métodos de acceso</h3>
        <p class="text-muted text-note mbe-item">También puedes entrar con un código por correo.</p>
        <div :class="ROW">
          <span class="grid min-w-0">
            <span :class="TITLE">Contraseña</span>
            <span :class="META">{{ hasPassword ? 'Configurada' : 'Sin contraseña' }}</span>
          </span>
          <a
            href="/login"
            class="text-text outline-accent px-group inline-flex min-h-11 items-center text-[14px] font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-label="Configurar o recuperar la contraseña"
          >
            {{ hasPassword ? 'Cambiar' : 'Configurar' }}
          </a>
        </div>
        <div v-for="provider in PROVIDERS" :key="provider.id" :class="ROW">
          <span class="grid min-w-0">
            <span :class="TITLE">{{ provider.label }}</span>
            <span :class="META">{{
              linked.includes(provider.id) ? 'Vinculado' : 'No vinculado'
            }}</span>
          </span>
          <NeonButton
            v-if="!linked.includes(provider.id)"
            :disabled="methods.busy.value"
            :aria-label="`Vincular ${provider.label}`"
            @click="methods.link(provider.id)"
          >
            Vincular
          </NeonButton>
        </div>
        <div v-for="key in methods.passkeys.value" :key="key.id" :class="ROW">
          <span class="grid min-w-0">
            <span :class="TITLE">{{ key.name || 'Passkey' }}</span>
            <span :class="META">Passkey</span>
          </span>
          <NeonButton
            danger
            :disabled="methods.busy.value"
            :aria-label="`Eliminar la passkey ${key.name || ''}`.trim()"
            @click="methods.removePasskey(key.id)"
          >
            Eliminar
          </NeonButton>
        </div>
        <div class="border-line pbs-sibling border-t">
          <NeonButton :disabled="methods.busy.value" @click="methods.addPasskey">
            Añadir passkey
          </NeonButton>
          <p v-if="methods.message.value" role="status" class="text-soft text-note">
            {{ methods.message.value }}
          </p>
        </div>
      </div>

      <div class="grid min-w-0 content-start" data-settings-sessions>
        <h3 :class="[SUBTITLE, 'mbe-item']">Dispositivos y sesiones</h3>
        <div v-for="session in sessions.sessions.value" :key="session.id" :class="ROW">
          <span class="grid min-w-0">
            <span :class="TITLE">
              {{ session.id === sessions.currentId.value ? 'Esta sesión' : 'Otra sesión' }}
            </span>
            <NeonDisclosure
              :label="`${sessionDevice(session.userAgent)} · ${lastUse(session.updatedAt)}`"
            >
              <p class="text-muted text-meta break-words">
                Último uso: {{ formatStamp(new Date(session.updatedAt).toISOString()) }}.
                {{ session.userAgent }}
              </p>
            </NeonDisclosure>
          </span>
          <NeonButton
            v-if="session.id !== sessions.currentId.value"
            :disabled="sessions.busy.value"
            aria-label="Cerrar esta sesión"
            @click="sessions.revoke(session.token)"
          >
            Cerrar
          </NeonButton>
        </div>
        <div v-if="hasOtherSessions" class="border-line pbs-sibling border-t">
          <NeonButton :disabled="sessions.busy.value" @click="sessions.revokeOthers">
            Cerrar las demás sesiones
          </NeonButton>
        </div>
      </div>
    </div>

    <div
      v-if="admin && registration"
      class="border-line gap-bond pbs-card grid border-t"
      data-settings-invitations
    >
      <h3 :class="SUBTITLE">Invitaciones y registro</h3>
      <div class="gap-sibling py-item flex min-h-16 flex-wrap items-center justify-between">
        <span class="text-[16px]">
          Registro <b>{{ registration.publicRegistration ? 'público' : 'solo por invitación' }}</b>
        </span>
        <NeonButton
          :disabled="invitations.busy.value"
          @click="
            invitations.update({
              action: 'policy',
              publicRegistration: !registration.publicRegistration,
            })
          "
        >
          {{
            registration.publicRegistration ? 'Cerrar registro público' : 'Abrir registro público'
          }}
        </NeonButton>
      </div>
      <NeonDisclosure label="Crear invitación">
        <div class="gap-sibling px-item pbe-group flex flex-wrap items-end">
          <label class="text-muted text-meta gap-item grid w-[170px] max-w-full font-bold">
            Plazas
            <input
              v-model.number="invitations.maxUses.value"
              type="number"
              min="1"
              max="10000"
              class="border-ctrl-line bg-panel text-text rounded-field outline-accent font-display px-group box-border min-h-[46px] w-full border text-[16px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
            />
          </label>
          <label class="text-muted text-meta gap-item grid w-[210px] max-w-full font-bold">
            Duración en días
            <input
              v-model.number="invitations.days.value"
              type="number"
              min="1"
              max="365"
              class="border-ctrl-line bg-panel text-text rounded-field outline-accent font-display px-group box-border min-h-[46px] w-full border text-[16px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
            />
          </label>
          <NeonButton :disabled="invitations.busy.value" @click="invitations.create">
            Crear enlace
          </NeonButton>
        </div>
      </NeonDisclosure>
      <p v-if="invitations.link.value" role="status" class="text-note">
        Comparte este enlace:
        <a :href="invitations.link.value" class="text-accent-text underline">{{
          invitations.link.value
        }}</a>
      </p>
      <div v-for="invitation in activeInvitations" :key="invitation.id" :class="ROW">
        <span class="grid min-w-0">
          <span :class="TITLE">
            {{ invitation.uses }} de {{ invitation.maxUses }} plazas usadas
          </span>
          <span :class="META">
            Caduca el {{ new Date(invitation.expiresAt).toLocaleDateString('es') }}
          </span>
        </span>
        <NeonButton
          danger
          :disabled="invitations.busy.value"
          aria-label="Revocar invitación"
          @click="invitations.update({ action: 'revoke', id: invitation.id })"
        >
          Revocar
        </NeonButton>
      </div>
      <NeonDisclosure
        v-if="pastInvitations.length"
        :label="`Ver anteriores (${pastInvitations.length})`"
      >
        <ul class="list-none">
          <li v-for="invitation in pastInvitations" :key="invitation.id" :class="ROW">
            <span class="grid min-w-0">
              <span :class="TITLE">
                {{ invitation.uses }} de {{ invitation.maxUses }} plazas usadas
              </span>
              <span :class="META">{{ overReason(invitation) }}</span>
            </span>
          </li>
        </ul>
      </NeonDisclosure>
    </div>
  </NeonSettingsBlock>
</template>
