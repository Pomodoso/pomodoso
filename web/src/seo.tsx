import { Head } from 'vite-react-ssg'
import { APP_STORE_ID } from './lib/ios.ts'

export const SITE = 'https://pomodoso.com'
const DEFAULT_IMG = `${SITE}/og.png`
const DEFAULT_IMG_ALT = 'Pomodoso logo with the tagline "Track your work, not your energy"'

/** Per-page head: title, description, canonical, Open Graph and Twitter. Rendered
 * into the static HTML at build (vite-react-ssg) and updated on the client. Every
 * page should render exactly one <Seo>. If you pass a custom `image`, pass a
 * matching `imageAlt` too — it defaults to describing the *default* og.png,
 * which would be wrong for any other image. */
export function Seo({
  title,
  description,
  path,
  image,
  imageAlt = DEFAULT_IMG_ALT,
  type = 'website',
  appBanner = false,
  jsonLd,
}: {
  title: string
  description: string
  path: string
  image?: string
  imageAlt?: string
  type?: 'website' | 'article'
  /** Safari's Smart App Banner, pointing iPhone visitors to the App Store. */
  appBanner?: boolean
  /** Structured data (schema.org), rendered as JSON-LD. */
  jsonLd?: object
}) {
  const url = `${SITE}${path}`
  const img = image ?? DEFAULT_IMG
  return (
    <Head>
      <title>{title}</title>
      <meta name="description" content={description} />
      <link rel="canonical" href={url} />
      <meta property="og:type" content={type} />
      <meta property="og:url" content={url} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:image" content={img} />
      <meta property="og:image:alt" content={imageAlt} />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={img} />
      {appBanner && <meta name="apple-itunes-app" content={`app-id=${APP_STORE_ID}`} />}
      {jsonLd && <script type="application/ld+json">{JSON.stringify(jsonLd)}</script>}
    </Head>
  )
}
