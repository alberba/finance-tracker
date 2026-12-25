export function getRequiredElement<T extends Element>(id: string): T {
  const element = document.getElementById(id)
  if (!element) {
    throw new Error(`Elemento requerido no encontrado: #${id}`)
  }
  return element as unknown as T
}
