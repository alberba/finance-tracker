import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

/**
 * Whether an element is on screen; true until the browser says otherwise. `top`
 * leaves out the pixels a fixed bar covers.
 */
export function useInView(element: Readonly<Ref<HTMLElement | null>>, top = 0): Ref<boolean> {
  const inView = ref(true)
  let observer: IntersectionObserver | undefined
  watch(element, (target) => {
    observer?.disconnect()
    inView.value = true
    if (!target) return
    observer = new IntersectionObserver(
      (entries) => {
        inView.value = entries.at(-1)?.isIntersecting ?? true
      },
      { rootMargin: `-${top}px 0px 0px` },
    )
    observer.observe(target)
  })
  onBeforeUnmount(() => observer?.disconnect())
  return inView
}
