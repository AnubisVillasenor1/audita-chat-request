import { Inter, JetBrains_Mono, Space_Grotesk } from 'next/font/google'
import type { Metadata, Viewport } from 'next'
import Link from 'next/link'
import { Analytics } from '@vercel/analytics/next'

import { SiteHeader } from '@/components/site-header'
import { TamvQuote } from '@/components/tamv-quote'
import { PRODUCTS } from '@/lib/products'
import { getSeoOrigin } from '@/lib/app-url'
import { TAMV_BRAND, TAMV_LEGAL_NOTICE, TAMV_RIGHTS_NOTICE } from '@/lib/tamv-identity'
import './globals.css'

const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-space-grotesk',
  display: 'swap',
})

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
})

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
})

/**
 * Base para las URLs absolutas de metadatos (Open Graph, Twitter, canonical).
 *
 * `getAppUrl()` devuelve "" cuando el entorno no declara `NEXT_PUBLIC_APP_URL`,
 * y eso es correcto para una redirección de pago: ahí un destino adivinado es
 * un riesgo. En metadatos el riesgo es el inverso —sin base, Next resuelve
 * `http://localhost:3000/og.png` y la tarjeta social nace muerta—, por eso el
 * default vive en `lib/app-url.ts`, compartido con robots y sitemap. Un
 * `NEXT_PUBLIC_APP_URL` explícito siempre gana.
 */
const metadataUrl = getSeoOrigin()
const description =
  'Play & Go, Creator Operating System de TAMV ONLINE: aprende producción musical, crea desde tu navegador y analiza el sonido con herramientas de audio y DSP. Aprende. Crea. Analiza. Evoluciona.'

export const metadata: Metadata = {
  metadataBase: new URL(metadataUrl),
  title: {
    default: 'Play & Go — Creator Operating System™',
    template: '%s · Play and Go by TAMV ONLINE',
  },
  description,
  applicationName: 'Play and Go by TAMV ONLINE',
  generator: 'Play and Go by TAMV ONLINE',
  authors: [{ name: 'Edwin Oswaldo Castillo Trejo', url: metadataUrl }, { name: 'TAMV Online Network', url: metadataUrl }],
  creator: 'TAMV ONLINE',
  publisher: 'TAMV ONLINE',
  keywords: [
    'producción musical con IA',
    'creación musical',
    'análisis de audio DSP',
    'Academy Studio AudioCore',
    'Play and Go',
    'TAMV ONLINE',
  ],
  category: 'education',
  openGraph: {
    type: 'website',
    locale: 'es_MX',
    url: metadataUrl,
    siteName: 'Play and Go by TAMV ONLINE',
    title: 'Play & Go — Creator Operating System™',
    description,
    images: [`${metadataUrl}/opengraph-image`],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Play and Go by TAMV ONLINE — Música con IA',
    description,
    images: [`${metadataUrl}/opengraph-image`],
  },
  alternates: { canonical: metadataUrl },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, 'max-image-preview': 'large' },
  },
  icons: {
    icon: [
      {
        url: '/icon-light-32x32.png',
        media: '(prefers-color-scheme: light)',
      },
      {
        url: '/icon-dark-32x32.png',
        media: '(prefers-color-scheme: dark)',
      },
      {
        url: '/icon.svg',
        type: 'image/svg+xml',
      },
    ],
    apple: '/apple-icon.png',
  },
}

export const viewport: Viewport = {
  // 'dark' fijo: la interfaz no tiene variante clara, y declarar 'light dark'
  // hacía que el navegador pintara el sobrellave en blanco antes del primer
  // fotograma, con el body oscuro ya montado.
  colorScheme: 'dark',
  themeColor: '#08090c',
}

/**
 * Datos estructurados del curso.
 *
 * Los precios se leen de `lib/products.ts`, el mismo objeto que consume
 * `/api/checkout`: un schema escrito a mano se desincroniza del cobro en el
 * primer cambio de tarifa, y ese desajuste es exactamente lo que Google penaliza.
 * Sin `NEXT_PUBLIC_APP_URL` el `@id` usa el dominio de producción declarado en
 * el código: seguir omitiendo el bloque dejaba el curso sin datos estructurados
 * en el entorno real, que es justo donde importan.
 */
function courseJsonLd() {
  const course = PRODUCTS['play-and-go-course']
  return {
    '@context': 'https://schema.org',
    '@type': 'Course',
    name: course.name,
    description: course.description,
    provider: {
      '@type': 'Organization',
      name: 'TAMV ONLINE',
      url: metadataUrl,
    },
    inLanguage: 'es-MX',
    isAccessibleForFree: false,
    offers: {
      '@type': 'Offer',
      url: `${metadataUrl}/precios`,
      price: (course.priceInCents / 100).toFixed(2),
      priceCurrency: 'MXN',
      availability: 'https://schema.org/InStock',
    },
  }
}

const FOOTER_LINKS = [
  { href: '/curso', label: 'Aprender' },
  { href: '/studio', label: 'Estudio' },
  { href: '/biblioteca', label: 'Mi música' },
  { href: '/comunidad', label: 'Comunidad' },
  { href: '/crecimiento', label: 'Crecimiento' },
  { href: '/precios', label: 'Planes y pago' },
  { href: '/perfil', label: 'Mi perfil' },
  { href: '/ajustes', label: 'Ajustes' },
  { href: '/vision', label: 'Visión' },
  { href: '/arquitectura', label: 'Arquitectura AudioCore' },
] as const

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const schema = courseJsonLd()

  return (
    <html
      lang="es"
      className={`dark bg-background ${spaceGrotesk.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body className="antialiased font-sans">
        <a
          href="#contenido"
          className="pg-shell sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[90] focus:rounded-full focus:bg-background focus:px-4 focus:py-2 focus:text-foreground"
        >
          Saltar al contenido
        </a>
        <SiteHeader />
        <div id="contenido">{children}</div>

        {/* Pie institucional visible en TODAS las páginas (frase estratégica §1) */}
        <footer className="pg-shell relative border-t border-[var(--pg-hairline)]">
          <div className="pg-container pb-12 pt-14">
            <div className="pg-footgrid">
              <div>
                <TamvQuote variant="footer" />
                <div className="mt-6 flex items-center gap-3" aria-label="Marcas oficiales">
                  <img src="/brand/play-go-official.png" alt="Play & Go" width={112} height={112} className="size-12 rounded-xl object-cover object-center ring-1 ring-[#d8c99d]/40" />
                  <img src="/brand/tamv-official.jpg" alt="TAMV Online Network" width={112} height={112} className="size-12 rounded-xl object-cover object-top ring-1 ring-[#d8c99d]/40" />
                  <p className="pg-note">{TAMV_BRAND} · Play &amp; Go</p>
                </div>
              </div>
              <div>
                <p className="pg-eyebrow mb-3">Explora la plataforma</p>
                {/* Mapa mínimo repetido en cada página: desde una lección, una factura
                    o los términos siempre hay un camino de vuelta al área personal. */}
                <nav aria-label="Área personal y planes" className="pg-footnav">
                  {FOOTER_LINKS.map((link) => (
                    <Link key={link.href} href={link.href}>{link.label}</Link>
                  ))}
                  <Link href="/presentacion">Presentación</Link>
                </nav>
              </div>
            </div>
            <span className="pg-rule mb-6 mt-10 block" />
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="pg-note">Crea. Aprende. Hazlo tuyo.</p>
              <div className="flex flex-wrap items-center gap-4">
                <Link href="/informacion" className="pg-minilink">Información</Link>
                <Link href="/terminos" className="pg-minilink">Términos y Condiciones</Link>
                <Link href="/privacidad" className="pg-minilink">Política de Privacidad</Link>
              </div>
            </div>
            <p className="mx-auto mt-4 max-w-3xl text-center text-[11px] leading-5 text-white/45">{TAMV_LEGAL_NOTICE} {TAMV_RIGHTS_NOTICE}</p>
          </div>
        </footer>

        {schema && (
          <script
            type="application/ld+json"
            // El objeto lo construye este archivo, no llega de un usuario.
            dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
          />
        )}
        {process.env.NODE_ENV === 'production' && <Analytics />}
      </body>
    </html>
  )
}
