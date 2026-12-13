import { onMounted, shallowRef } from 'vue'
import { isReadOnlyDemoActive } from '../lib/client/demo-source'
import { useSettingsStore } from '../stores/settings'
export function useSecuritySettings() {
  const available = shallowRef(false)
  const admin = shallowRef(false)
  onMounted(async () => {
    if (isReadOnlyDemoActive()) return
    const security = await useSettingsStore().fetchSecurityAvailability()
    available.value = security.available
    admin.value = security.admin
  })
  return { available, admin }
}
