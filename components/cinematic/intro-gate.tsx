'use client'

import { useCallback, useEffect, useState } from 'react'
import { Film } from 'lucide-react'

import { CourseDashboard } from '@/components/course-dashboard'
import { AudioPresentation } from './audio-presentation'
import { markIntroSeen } from '@/lib/cinematic/gate'

/**
 * Entrada a la portada.
 *
 * La presentación cinematográfica ya no bloquea la primera visita: la portada
 * abre directo en el panel de trabajo y la presentación queda a un clic
 * («Ver presentación») o se fuerza con `?intro=on` (la ruta /presentacion
 * redirige ahí). Así nadie tiene que atravesar una pantalla de audio para
 * empezar a crear.
 */
export function IntroGate() {
  const [isIntroVisible, setIsIntroVisible] = useState(false)
  const [gateReady, setGateReady] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setIsIntroVisible(params.get('intro') === 'on')
    setGateReady(true)
  }, [])

  const closeIntro = useCallback(() => {
    markIntroSeen()

    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      if (url.searchParams.get('intro') === 'on') {
        url.searchParams.delete('intro')
        window.history.replaceState(
          window.history.state,
          '',
          `${url.pathname}${url.search}${url.hash}`,
        )
      }
    }

    setIsIntroVisible(false)
  }, [])

  const openPresentation = useCallback(() => {
    setIsIntroVisible(true)
  }, [])

  return (
    <>
      {gateReady && !isIntroVisible && <CourseDashboard />}

      {isIntroVisible && (
        <AudioPresentation enabled={gateReady} onComplete={closeIntro} />
      )}

      {gateReady && !isIntroVisible && (
        <div className="pg-shell fixed bottom-24 right-5 z-40 inline-flex max-sm:right-3 max-sm:hidden">
          <button
            type="button"
            onClick={openPresentation}
            aria-label="Ver la presentación de Play & Go"
            className="pg-btn pg-btn-ghost pg-btn-sm inline-flex items-center gap-2 font-mono text-[9.5px] uppercase tracking-[0.2em] transition-opacity hover:opacity-90 active:scale-95"
          >
            <Film className="size-3.5" aria-hidden="true" />
            <span>Ver presentación</span>
          </button>
        </div>
      )}
    </>
  )
}
