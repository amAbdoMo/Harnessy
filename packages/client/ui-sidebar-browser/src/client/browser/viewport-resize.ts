/** Size and aspect ratio calculations for the live native viewport. */
import { BROWSER_DIMENSION_BOUNDS, type BrowserDimensions } from './defaults.ts'

const { min, max } = BROWSER_DIMENSION_BOUNDS

function clamp(value: number, lower: number = min, upper: number = max): number {
  return Math.min(upper, Math.max(lower, value))
}

/**
 * Apply a field value or single-axis resize with an optional locked ratio.
 * @param dimensions - dimensions before the resize.
 * @param axis - dimension requested by the user.
 * @param value - requested size in CSS pixels.
 * @param aspectRatio - locked width divided by height, or undefined.
 * @returns bounded whole CSS pixels.
 */
export function resizeViewportAxis(dimensions: BrowserDimensions, axis: keyof BrowserDimensions, value: number,
  aspectRatio: number | undefined): BrowserDimensions {
  if (aspectRatio === undefined) return { ...dimensions, [axis]: Math.round(clamp(value)) }
  const ratio = axis === 'width' ? aspectRatio : 1 / aspectRatio
  const primary = clamp(value, Math.max(min, min * ratio), Math.min(max, max * ratio))
  const secondary = Math.round(primary / ratio)
  return axis === 'width' ? { width: Math.round(primary), height: secondary }
    : { width: secondary, height: Math.round(primary) }
}

/**
 * Resolve a drag from its starting dimensions and signed movement in CSS pixels.
 * @param start - dimensions at the start of the gesture.
 * @param delta - change to each dimension, with zero on an untouched axis.
 * @param aspectRatio - locked width divided by height, or undefined.
 * @returns bounded whole CSS pixels. A locked corner follows the larger relative change.
 */
export function resizeViewportDrag(start: BrowserDimensions, delta: BrowserDimensions, aspectRatio: number | undefined): BrowserDimensions {
  if (aspectRatio === undefined) return {
    width: Math.round(clamp(start.width + delta.width)), height: Math.round(clamp(start.height + delta.height)),
  }
  const axis = Math.abs(delta.width / start.width) >= Math.abs(delta.height / start.height) ? 'width' : 'height'
  return resizeViewportAxis(start, axis, start[axis] + delta[axis], aspectRatio)
}
