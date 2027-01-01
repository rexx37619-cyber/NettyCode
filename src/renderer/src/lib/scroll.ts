/**
 * Chromium 133+ returns a Promise from Element.scrollIntoView() when called with
 * `behavior: 'smooth'`. Never let a React effect implicitly return that Promise
 * (React would treat it as a cleanup function and throw "destroy is not a function"
 * on the next run or unmount). This helper absorbs the result and any rejection.
 */
export function scrollIntoViewSafely(
  element: Element | null | undefined,
  options?: ScrollIntoViewOptions
): void {
  if (!element) return
  try {
    const pending = (element as Element & { scrollIntoView(opts?: ScrollIntoViewOptions): unknown }).scrollIntoView(
      options
    ) as { catch?: (onRejected: () => void) => unknown } | undefined
    if (pending && typeof pending.catch === 'function') pending.catch(() => undefined)
  } catch {
    // Scrolling is cosmetic — never let it break rendering.
  }
}
