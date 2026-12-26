'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ChevronRight, Menu, X } from 'lucide-react'

import { useSession } from '@/lib/auth-client'

const NAV_LINKS = [
  { href: '/curso', label: 'Aprender' },
  { href: '/studio', label: 'Estudio' },
  { href: '/biblioteca', label: 'Mi música' },
  { href: '/comunidad', label: 'Comunidad' },
  { href: '/precios', label: 'Planes' },
] as const

const ACCOUNT_LINKS = [
  { href: '/perfil', label: 'Mi perfil' },
  { href: '/crecimiento', label: 'Crecimiento' },
  { href: '/voz', label: 'Voz' },
  { href: '/ajustes', label: 'Ajustes' },
  { href: '/presentacion', label: 'Presentación' },
] as const

function isActivePath(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`)
}

/**
 * Cabecera global: una sola navegación para todas las pantallas.
 * Antes cada página tenía su propia cabecera (o ninguna) y la portada repetía
 * su propio menú; ahora el mapa es el mismo en cualquier ruta.
 */
export function SiteHeader() {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const { data: session } = useSession()
  const signedIn = Boolean(session?.user)

  useEffect(() => {
    setOpen(false)
  }, [pathname])

  useEffect(() => {
    if (!open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previous
    }
  }, [open])

  return (
    <div className="pg-shell">
      <header className="pg-appbar">
        <div className="pg-container pg-appbar__inner">
          <Link href="/" className="pg-appbar__brand" aria-label="Play and Go — Inicio">
            <span className="pg-appbar__mark">
              <img src="/brand/play-go-official.png" alt="" width={36} height={36} />
            </span>
            <span className="pg-appbar__wordmark">
              Play <b>&amp;</b> Go
              <small>por TAMV Online Network</small>
            </span>
          </Link>

          <nav aria-label="Navegación principal" className="pg-appbar__nav">
            {NAV_LINKS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="pg-appbar__link"
                aria-current={isActivePath(pathname, item.href) ? 'page' : undefined}
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <div className="pg-appbar__actions">
            {signedIn ? (
              <Link href="/perfil" className="pg-btn pg-btn-ghost pg-btn-sm pg-appbar__account">Mi perfil</Link>
            ) : (
              <>
                <Link href="/auth" className="pg-appbar__signin">Entrar</Link>
                <Link href="/auth?mode=signup" className="pg-btn pg-btn-primary pg-btn-sm pg-appbar__cta">Crear cuenta</Link>
              </>
            )}
            <button
              type="button"
              className="pg-appbar__menu"
              aria-label={open ? 'Cerrar menú' : 'Abrir menú'}
              aria-expanded={open}
              aria-controls="site-nav-drawer"
              onClick={() => setOpen((value) => !value)}
            >
              {open ? <X size={18} aria-hidden /> : <Menu size={18} aria-hidden />}
              <span>Menú</span>
            </button>
          </div>
        </div>
        <span className="pg-appbar__line" aria-hidden="true" />
      </header>

      {open && (
        <div
          className="nav-backdrop"
          onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false) }}
        >
          <aside
            id="site-nav-drawer"
            className="nav-drawer pg-shell"
            role="dialog"
            aria-modal="true"
            aria-label="Navegación"
          >
            <div className="nav-drawer-head">
              <span className="flex items-center gap-3">
                <span className="pg-appbar__mark"><img src="/brand/play-go-official.png" alt="" width={32} height={32} /></span>
                <span className="pg-appbar__wordmark">Play <b>&amp;</b> Go</span>
              </span>
              <button
                type="button"
                autoFocus
                className="cinema-control"
                aria-label="Cerrar menú"
                onClick={() => setOpen(false)}
              >
                <X size={18} aria-hidden />
              </button>
            </div>

            <div className="nav-drawer-scroll">
              <p className="pg-eyebrow">Explorar</p>
              <ul className="nav-drawer-links">
                {NAV_LINKS.map((item) => (
                  <li key={item.href}>
                    <Link className="nav-drawer-link" href={item.href} aria-current={isActivePath(pathname, item.href) ? 'page' : undefined}>
                      {item.label}
                      <ChevronRight size={15} aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>

              <p className="pg-eyebrow mt-7">Tu cuenta</p>
              <ul className="nav-drawer-links">
                {ACCOUNT_LINKS.map((item) => (
                  <li key={item.href}>
                    <Link className="nav-drawer-link" href={item.href}>
                      {item.label}
                      <ChevronRight size={15} aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>

            <div className="nav-drawer-foot">
              {signedIn ? (
                <Link href="/perfil" className="pg-btn pg-btn-primary w-full justify-center" onClick={() => setOpen(false)}>
                  Ir a mi perfil
                </Link>
              ) : (
                <>
                  <Link href="/auth?mode=signup" className="pg-btn pg-btn-primary w-full justify-center" onClick={() => setOpen(false)}>
                    Crear cuenta gratis
                  </Link>
                  <Link href="/auth" className="pg-btn pg-btn-ghost w-full justify-center" onClick={() => setOpen(false)}>
                    Ya tengo cuenta · Entrar
                  </Link>
                </>
              )}
              <p className="nav-drawer-note">Sin tarjeta para crear cuenta. El pago lo procesa Stripe.</p>
            </div>
          </aside>
        </div>
      )}
    </div>
  )
}
