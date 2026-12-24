import { APP_STORE_URL, IOS_SHOTS } from '../lib/ios.ts'

/** Apple's official "Download on the App Store" badge (marketing guidelines:
 * unmodified artwork, at least 40 px tall on screen). */
export function AppStoreBadge({ height = 44 }: { height?: number }) {
  return (
    <a href={APP_STORE_URL} aria-label="Download Pomodoso on the App Store" style={{ display: 'inline-flex', lineHeight: 0 }}>
      <img src="/app-store-badge.svg" alt="Download on the App Store" height={height} width={Math.round(height * 2.99)} style={{ height, width: 'auto' }} />
    </a>
  )
}

/** A screenshot inside a drawn iPhone frame. */
export function Phone({ src, alt, width = 240, eager = false }: { src: string; alt: string; width?: number; eager?: boolean }) {
  return (
    <div className="ios-phone" style={{ width }}>
      <img src={src} alt={alt} width={660} height={1434} loading={eager ? 'eager' : 'lazy'} decoding="async" />
    </div>
  )
}

/** Three phones fanned out: the hero image for the iPhone app. */
export function PhoneFan({ eager = false }: { eager?: boolean }) {
  const [today, focus, habits] = [IOS_SHOTS[0], IOS_SHOTS[1], IOS_SHOTS[3]]
  return (
    <div className="ios-fan" aria-label="Pomodoso for iPhone screenshots">
      <div className="ios-fan-side ios-fan-left"><Phone src={habits.src} alt={habits.alt} eager={eager} /></div>
      <div className="ios-fan-center"><Phone src={focus.src} alt={focus.alt} eager={eager} /></div>
      <div className="ios-fan-side ios-fan-right"><Phone src={today.src} alt={today.alt} eager={eager} /></div>
    </div>
  )
}
