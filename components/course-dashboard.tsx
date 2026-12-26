'use client'

import { useEffect, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  CreditCard,
  Headphones,
  MessageCircle,
  Music2,
  Send,
  ShieldCheck,
  Sparkles,
  UserPlus,
  UserRound,
  X,
} from 'lucide-react'
import Link from 'next/link'

import { Dialog } from '@/components/ui/dialog'
import { HeroSlider } from '@/components/cinematic/hero-slider'
import { ModuleGrid } from '@/components/cinematic/module-grid'
import { ParticleField } from '@/components/cinematic/particle-field'
import { Reveal } from '@/components/reveal'
import { hookRouteById } from '@/lib/music/hook-bridge'
import { COURSE_PRODUCT } from '@/lib/products'

/**
 * Precio único de verdad: se lee de `lib/products.ts`, que es lo que cobra el
 * checkout. Estaba escrito a mano como "$490 MXN" mientras la pasarela pedía
 * $500, así que la landing anunciaba un precio que ningún pago podía cumplir.
 */
const coursePrice = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }).format(COURSE_PRODUCT.priceInCents / 100)

const prompts = [
  { name: 'Pop cinematográfico', meta: '96 BPM · voz femenina íntima · piano felt', copy: 'Pop alternativo cinematográfico, 96 BPM, voz femenina íntima y aireada, versos minimalistas con piano felt, pre-coro ascendente, coro amplio con cuerdas y batería orgánica, mezcla cálida y dinámica.', image: '/visuals/golden-wave.png' },
  { name: 'Reggaetón nocturno', meta: '92 BPM · voz masculina suave · dembow profundo', copy: 'Reggaetón oscuro y elegante, 92 BPM, voz masculina suave con flow conversado, dembow profundo, synth bass cálido, percusión seca, atmósfera nocturna y hook memorable.', image: '/visuals/playlist-night.png' },
  { name: 'Lo-fi para estudiar', meta: '78 BPM · instrumental · Rhodes · swing', copy: 'Lo-fi hip hop instrumental, 78 BPM, acordes de jazz en Rhodes, batería con swing humano, textura de vinilo, bajo redondo, ambiente de cafetería y dinámica relajada.', image: '/visuals/aurora-studio.png' },
]

type ChatMessage = { from: 'user' | 'bot'; text: string; source: 'user' | 'model' | 'guide' }

/**
 * Qué dice la burbuja de su propio origen.
 *
 * El guía muchas veces respondía con contenido del curso sin que ningún modelo
 * estuviera implicado. `source` ya llegaba del servidor; lo que faltaba era
 * mostrarlo. Etiqueta corta para no competir con la respuesta.
 */
const PROVENANCE: Record<ChatMessage['source'], string> = {
  user: 'Tú',
  model: 'Respuesta de modelo',
  guide: 'Contenido del curso',
}

export function CourseDashboard() {
  const [template, setTemplate] = useState<{ name: string; copy: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [showRegister, setShowRegister] = useState(false)
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState('')
  // El mismo `status` sirve para un aviso recuperable (el portapapeles bloqueado,
  // «preparando tu acceso») y para un fallo real (el error que devolvió /api/checkout).
  // El color no puede ser uno solo: el tono lo decide quien escribe el mensaje, no el
  // JSX, y viene del sistema (`--pg-amber` / `--pg-magenta`), no de un style en línea.
  const [statusTone, setStatusTone] = useState<'pending' | 'error'>('pending')
  const [chatOpen, setChatOpen] = useState(false)
  const [chatInput, setChatInput] = useState('')
  const [chatBusy, setChatBusy] = useState(false)
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    { from: 'bot', text: 'Hola, soy el guía de Play and Go. Pregúntame por el curso, el precio, los pagos, tu idea musical o tus letras.', source: 'guide' },
  ])

  /**
   * Handoff del Instant Composer.
   *
   * El Hook & Bridge enlaza aquí con `?asistente=<ruta>&idea=<texto>`. Se lee
   * con `window.location` en un efecto —no con `useSearchParams`— para no
   * obligar a envolver toda la portada en un Suspense. El mensaje inicial es
   * determinista y declara `source: 'guide'`: no se finge una llamada al modelo
   * ni se gasta cuota antes de que la persona escriba.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const routeId = params.get('asistente')
    const idea = params.get('idea')?.slice(0, 80).trim()
    if (!routeId && !idea) return
    const route = hookRouteById(routeId)
    setChatOpen(true)
    setChatMessages((messages) => [
      ...messages,
      {
        from: 'bot',
        text: route
          ? `Vi que creaste «${idea || 'una pista'}» en el Instant Composer y te interesa la ${route.eyebrow.toLowerCase()}. ${route.assistantReply}`
          : `Vi que creaste «${idea || 'una pista'}» en el Instant Composer. ¿Quieres aprender a producirla, a programar herramientas musicales o a convertir esa habilidad en un producto?`,
        source: 'guide',
      },
    ])
    setChatInput(route?.assistantQuestion ?? '¿Cuál es mi primer paso?')
  }, [])

  /**
   * Pregunta al guía del curso.
   *
   * La respuesta viene de `/api/agent`, que usa el proveedor configurado y, si
   * falta o falla, contesta con el contenido real del curso. La procedencia
   * viaja en `source` y la burbuja la imprime, en lugar de fingir IA.
   */
  async function sendChat(event: React.FormEvent) {
    event.preventDefault()
    const text = chatInput.trim()
    if (!text || chatBusy) return

    setChatBusy(true)
    setChatMessages((messages) => [...messages, { from: 'user', text, source: 'user' }])
    setChatInput('')

    const history = chatMessages.slice(-6).map((message) => ({
      role: message.from === 'user' ? 'user' : 'assistant',
      content: message.text,
    }))

    try {
      const response = await fetch('/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, history }),
      })
      const data: { answer?: string; source?: string } | null = await response.json().catch(() => null)
      const answer = data?.answer ?? 'No pude responder ahora. Prueba otra vez en un minuto.'
      setChatMessages((messages) => [...messages, { from: 'bot', text: answer, source: data?.source === 'llm' ? 'model' : 'guide' }])
    } catch {
      setChatMessages((messages) => [...messages, { from: 'bot', text: 'Se cortó la conexión con el guía. Vuelve a preguntar.', source: 'guide' }])
    } finally {
      setChatBusy(false)
    }
  }

  /**
   * Copiar y personalizar: el botón existía y no copiaba nada, sólo cerraba el
   * diálogo. Ahora escribe al portapapeles y lo confirma; si el navegador exige
   * un contexto seguro o un permiso y falla, el texto sigue seleccionable.
   */
  async function copyTemplate() {
    if (!template) return
    try {
      await navigator.clipboard.writeText(template.copy)
      setCopied(true)
      setStatus('')
      window.setTimeout(() => setCopied(false), 2400)
    } catch {
      setCopied(false)
      setStatusTone('pending')
      setStatus('Tu navegador no permitió copiar automáticamente: selecciona el texto y usa Ctrl+C.')
    }
  }

  async function startCheckout(event: React.FormEvent) {
    event.preventDefault()
    setStatus('Preparando tu acceso...')
    setStatusTone('pending')
    const response = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId: COURSE_PRODUCT.id }) })
    const data: { url?: string; error?: string } = await response.json()
    if (data.url) window.location.href = data.url
    else {
      setStatusTone('error')
      setStatus(data.error ?? 'Revisa tus datos e intenta de nuevo.')
    }
  }

  /**
   * Tres caminos claros desde la portada. Reemplazan al muro de secciones
   * repetidas: cada uno responde «¿qué hago ahora?» en una línea.
   */
  const paths = [
    {
      href: '/crear',
      icon: Music2,
      eyebrow: 'Crear',
      title: 'Crear una canción',
      body: 'Describe una idea en una frase y escucha una pista real sintetizada en tu navegador. Sin cuenta ni tarjeta.',
      action: 'Crear mi primera pista',
      primary: true,
    },
    {
      href: '/curso',
      icon: BookOpen,
      eyebrow: 'Aprender',
      title: 'Aprender produciendo',
      body: 'Cinco módulos prácticos: de la idea al release, con ejercicios, prompts y entregables.',
      action: 'Ver el programa',
      primary: false,
    },
    {
      href: '/biblioteca',
      icon: Headphones,
      eyebrow: 'Tu obra',
      title: 'Escuchar y guardar',
      body: 'Todo lo que compongas queda en tu biblioteca, listo para escuchar y descargar en WAV.',
      action: 'Abrir mi música',
      primary: false,
    },
  ] as const

  /**
   * Cuatro puertas, sin menús escondidos: crear la cuenta, ver tu perfil,
   * escuchar tu música y pagar tu plan.
   */
  const spaceCards = [
    {
      href: '/auth?mode=signup',
      icon: UserPlus,
      eyebrow: 'Paso 1',
      title: 'Crear cuenta',
      body: 'Es gratis y no pide tarjeta. Con la cuenta se guardan tus canciones y tu progreso.',
      action: 'Registrarme',
      primary: true,
    },
    {
      href: '/perfil',
      icon: UserRound,
      eyebrow: 'Tu cuenta',
      title: 'Mi perfil',
      body: 'Tu plan, el cupo que te queda, tu avance y el botón para cerrar sesión.',
      action: 'Ver mi perfil',
      primary: false,
    },
    {
      href: '/biblioteca',
      icon: Music2,
      eyebrow: 'Tu obra',
      title: 'Mi música',
      body: 'Todo lo que has compuesto, listo para escuchar y descargar en WAV.',
      action: 'Abrir mi música',
      primary: false,
    },
    {
      href: '/precios',
      icon: CreditCard,
      eyebrow: 'Pagos',
      title: 'Planes y pago',
      body: `Compara el plan gratuito con el curso (${coursePrice}, pago único) y el estudio mensual. El cobro lo procesa Stripe.`,
      action: 'Ver planes y precios',
      primary: false,
    },
  ] as const

  return <main className="pg-shell relative min-h-screen overflow-x-clip" style={{ background: 'var(--pg-bg)' }}>
    <div aria-hidden="true" className="pg-glow" />
    <ParticleField />

    {/* ---------------------------------------------------------- HERO */}
    <section className="pg-section" style={{ paddingTop: 'clamp(1rem, 2vw, 1.75rem)' }}>
      <div className="pg-container">
        <HeroSlider />
      </div>
    </section>

    {/* ----------------------------------------------------- EMPIEZA AQUÍ */}
    <section id="empieza" className="pg-section">
      <div className="pg-container">
        <div className="max-w-2xl">
          <p className="pg-eyebrow">Empieza aquí</p>
          <h2 className="pg-title">Tres caminos. Ninguno empieza con un formulario.</h2>
          <p className="pg-lede">
            Elige por dónde entrar. Puedes probar sin cuenta, aprender a tu ritmo y guardar tu música cuando quieras.
          </p>
        </div>
        <div className="mt-9 grid gap-4 md:grid-cols-3">
          {paths.map((path, index) => (
            <Reveal key={path.title} delay={index * 70}>
              <Link
                href={path.href}
                className={`pg-card pg-card-hover flex h-full flex-col p-6${path.primary ? ' pg-card-featured' : ''}`}
              >
                <span className="flex items-center justify-between gap-3">
                  <span className="pg-mark"><path.icon size={18} /></span>
                  <span className="pg-eyebrow">{path.eyebrow}</span>
                </span>
                <strong className="mt-5 block" style={{ fontSize: 'var(--pg-step-2)', color: 'var(--pg-ink)', letterSpacing: '-0.02em' }}>
                  {path.title}
                </strong>
                <span className="mt-2 block flex-1 text-[13px] leading-6" style={{ color: 'var(--pg-muted)' }}>
                  {path.body}
                </span>
                <span className="mt-5 inline-flex items-center gap-1.5 text-[13px] font-medium" style={{ color: 'var(--pg-cyan)' }}>
                  {path.action} <ArrowRight size={13} />
                </span>
              </Link>
            </Reveal>
          ))}
        </div>
      </div>
    </section>

    {/* ------------------------------------------------- HOOK & BRIDGE */}
    <section id="instant-composer" className="pg-section">
      <div className="pg-container grid items-center gap-8 lg:grid-cols-[1.05fr_.95fr]">
        <div>
          <p className="pg-eyebrow">Instant Composer</p>
          <h2 className="pg-title">Tu primera canción no tiene que empezar con un formulario.</h2>
          <p className="pg-lede mt-3">
            Escribe dos o tres palabras y escucha una pista real, sintetizada en tu navegador. Sin cuenta, sin tarjeta y
            sin consumir tu cupo de voces. Después decides si quieres aprender a controlarla, programarla o convertir esa
            habilidad en un producto.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <Link href="/crear" className="pg-btn pg-btn-primary">
              Probar el Instant Composer <ArrowRight size={15} />
            </Link>
          </div>
          <p className="pg-note mt-4 flex items-start gap-2">
            <ShieldCheck size={15} className="pg-accent-mint mt-0.5" aria-hidden />
            <span>
              La pista se genera con Web Audio API y Tone.js dentro de tu dispositivo. Tu idea no se envía a un servidor
              para sonar y no se usa IA remota en esta versión.
            </span>
          </p>
        </div>

        <div className="pg-card p-6">
          <p className="pg-eyebrow">El puente, en tres pasos</p>
          <ol className="mt-5 grid gap-4">
            <li className="flex items-start gap-3">
              <span className="pg-num">1</span>
              <span>
                <strong className="block text-sm" style={{ color: 'var(--pg-ink)' }}>Escribe y escucha</strong>
                <span className="pg-note mt-1 block">Una idea corta produce un arreglo completo en segundos, sin registro.</span>
              </span>
            </li>
            <li className="flex items-start gap-3">
              <span className="pg-num">2</span>
              <span>
                <strong className="block text-sm" style={{ color: 'var(--pg-ink)' }}>Entiende qué pasó</strong>
                <span className="pg-note mt-1 block">La interfaz muestra género, tempo, tonalidad y la razón de cada decisión.</span>
              </span>
            </li>
            <li className="flex items-start gap-3">
              <span className="pg-num">3</span>
              <span>
                <strong className="block text-sm" style={{ color: 'var(--pg-ink)' }}>Elige una ruta</strong>
                <span className="pg-note mt-1 block">Productor, desarrollador o producto. Cada una empieza con un reto de cinco minutos.</span>
              </span>
            </li>
          </ol>
          <div className="mt-5 flex flex-wrap gap-2">
            <span className="pg-chip" data-tone="amber">Sin registro</span>
            <span className="pg-chip" data-tone="violet">Sin tarjeta</span>
            <span className="pg-chip" data-tone="mint">Sin subir tu idea</span>
          </div>
        </div>
      </div>
    </section>

    {/* ------------------------------------------------------ PROGRAMA */}
    <ModuleGrid />

    {/* ------------------------------------------------------- ESTUDIO */}
    <section id="estudio" className="pg-section">
      <div className="pg-container">
        <Reveal>
          <div className="pg-card p-6 sm:p-10" style={{ borderColor: 'color-mix(in srgb, var(--pg-cyan) 30%, transparent)' }}>
            <div className="flex flex-wrap items-start justify-between gap-6">
              <div className="max-w-xl">
                <p className="pg-eyebrow">Estudio Play and Go</p>
                <h2 className="pg-title">Pon a prueba lo aprendido</h2>
                <p className="pg-lede">
                  El motor local compone y renderiza en tu navegador sin costo: tu dirección de voz, tempo, género e
                  instrumentación se convierte en audio descargable. Con inscripción activa se añaden voces y mezcla
                  completa.
                </p>
              </div>
              <div className="pg-metric items-center px-5 py-4 text-center" style={{ border: '1px solid color-mix(in srgb, var(--pg-amber) 24%, transparent)', background: 'color-mix(in srgb, var(--pg-amber) 7%, transparent)' }}>
                <b>2 / día</b>
                <span>Inscripción Pro</span>
              </div>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link href="/studio" className="pg-btn pg-btn-primary">Abrir el compositor <Music2 size={15} /></Link>
              <Link href="/biblioteca" className="pg-btn pg-btn-ghost">Ver mi biblioteca</Link>
              <button type="button" className="pg-btn pg-btn-ghost" onClick={() => setShowRegister(true)}>
                Inscribirme al curso · {coursePrice}
              </button>
            </div>
          </div>
        </Reveal>

        <div className="mt-10">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-xl">
              <p className="pg-eyebrow">Ideas para empezar</p>
              <h3 className="pg-title" data-size="sm">Plantillas que sí producen resultados</h3>
            </div>
            <span className="pg-chip" data-tone="violet">3 plantillas</span>
          </div>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {prompts.map((item, index) => (
              <Reveal key={item.name} delay={index * 70}>
                <button
                  type="button"
                  onClick={() => { setTemplate({ name: item.name, copy: item.copy }); setCopied(false); setStatus('') }}
                  className="pg-card pg-card-hover relative h-full overflow-hidden p-5 text-left"
                >
                  <img src={item.image} alt="" aria-hidden="true" loading="lazy" className="prompt-visual absolute inset-0 h-full w-full object-cover" />
                  <span className="relative z-10 flex items-center justify-between">
                    <span className="pg-chip" data-tone="violet">Plantilla</span>
                    <Sparkles size={17} style={{ color: 'var(--pg-cyan)' }} />
                  </span>
                  <strong className="relative z-10 mt-6 block" style={{ fontSize: 'var(--pg-step-1)', fontWeight: 600, color: 'var(--pg-ink)' }}>{item.name}</strong>
                  <span className="relative z-10 mt-1.5 block font-mono" style={{ fontSize: 'var(--pg-step--1)', color: 'var(--pg-cyan)' }}>{item.meta}</span>
                  <span className="relative z-10 mt-4 inline-flex items-center gap-2" style={{ fontSize: 'var(--pg-step--1)', color: 'var(--pg-muted)' }}>
                    Abrir plantilla <ArrowRight size={13} />
                  </span>
                </button>
              </Reveal>
            ))}
          </div>
        </div>
      </div>
    </section>

    {/* ------------------------------------------------------ TU ESPACIO */}
    <section id="tu-espacio" className="pg-section">
      <div className="pg-container">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-2xl">
            <p className="pg-eyebrow">Tu espacio</p>
            <h2 className="pg-title">¿Dónde está cada cosa?</h2>
            <p className="pg-lede">
              Cuatro puertas, sin menús escondidos: crear la cuenta, ver tu perfil, escuchar tu música y pagar tu plan.
            </p>
          </div>
          <Link href="/auth" className="pg-navlink">
            Ya tengo cuenta · Entrar
          </Link>
        </div>
        <div className="mt-9 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {spaceCards.map((card, index) => (
            <Reveal key={card.title} delay={index * 60}>
              <Link
                href={card.href}
                className={`pg-card pg-card-hover flex h-full flex-col p-5${card.primary ? ' pg-card-featured' : ''}`}
              >
                <span className="flex items-center justify-between gap-3">
                  <span className="pg-mark">
                    <card.icon size={18} />
                  </span>
                  <span className="pg-eyebrow">{card.eyebrow}</span>
                </span>
                <strong className="mt-5 block" style={{ fontSize: 'var(--pg-step-1)', color: 'var(--pg-ink)' }}>
                  {card.title}
                </strong>
                <span className="mt-2 block flex-1 text-[13px] leading-5" style={{ color: 'var(--pg-muted)' }}>
                  {card.body}
                </span>
                <span className="mt-5 flex items-center gap-1.5 text-[13px]" style={{ color: 'var(--pg-cyan)' }}>
                  {card.action} <ArrowRight size={13} />
                </span>
              </Link>
            </Reveal>
          ))}
        </div>
      </div>
    </section>

    {/* ------------------------------------------------------ ASISTENTE */}
    <button
      id="asistente"
      type="button"
      aria-label={chatOpen ? 'Cerrar asistente del curso' : 'Abrir asistente del curso'}
      aria-expanded={chatOpen}
      onClick={() => setChatOpen((value) => !value)}
      className="assistant-orb fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full px-4 py-3 shadow-2xl backdrop-blur-xl transition hover:scale-[1.04]"
      style={{ border: '1px solid color-mix(in srgb, var(--pg-cyan) 55%, transparent)', background: 'var(--pg-orb)', color: 'var(--pg-cyan)' }}
    >
      <span className="hidden font-mono uppercase tracking-[.16em] sm:inline" style={{ fontSize: 'var(--pg-step--2)' }}>Pregúntale a la guía</span>
      <MessageCircle size={18} />
    </button>

    {chatOpen && (
      <aside
        aria-label="Asistente del curso"
        className="pg-shell fixed bottom-24 right-5 z-40 flex w-[min(92vw,380px)] flex-col overflow-hidden rounded-3xl shadow-2xl backdrop-blur-xl"
        style={{ border: '1px solid color-mix(in srgb, var(--pg-cyan) 32%, transparent)', background: 'var(--pg-console)' }}
      >
        <div className="flex items-center justify-between gap-4 p-4" style={{ borderBottom: '1px solid var(--pg-hairline)' }}>
          <div>
            <p className="pg-eyebrow">Guía Play and Go</p>
            <h2 className="mt-1 text-sm font-semibold">Asistente del curso</h2>
          </div>
          <button type="button" aria-label="Cerrar asistente" onClick={() => setChatOpen(false)} style={{ color: 'var(--pg-muted)' }}>
            <X size={18} />
          </button>
        </div>
        <div className="flex max-h-80 flex-col gap-3 overflow-y-auto p-4">
          {chatMessages.map((message, index) => (
            <div key={index} className="pg-bubble" data-from={message.from}>
              {message.text}
              <span className="pg-provenance">{PROVENANCE[message.source]}</span>
            </div>
          ))}
          {chatBusy && <p className="pg-provenance" style={{ margin: 0 }}>Consultando…</p>}
        </div>
        <form onSubmit={sendChat} className="flex items-center gap-2 p-3" style={{ borderTop: '1px solid var(--pg-hairline)' }}>
          <label className="sr-only" htmlFor="pg-chat-input">Pregunta al asistente</label>
          <input
            id="pg-chat-input"
            autoFocus
            value={chatInput}
            onChange={(event) => setChatInput(event.target.value)}
            placeholder="¿Qué quieres saber?"
            className="pg-field flex-1"
            style={{ fontSize: 'var(--pg-step--1)' }}
          />
          <button
            type="submit"
            aria-label="Enviar pregunta"
            disabled={chatBusy}
            className="flex size-10 shrink-0 items-center justify-center rounded-xl disabled:opacity-60"
            style={{ background: 'var(--pg-cyan)', color: 'var(--pg-bg)' }}
          >
            <Send size={16} />
          </button>
        </form>
      </aside>
    )}

    {/* --------------------------------------------------------- MODALES */}
    <Dialog
      open={Boolean(template)}
      onClose={() => setTemplate(null)}
      eyebrow="Prompt listo para adaptar"
      title={template?.name ?? 'Plantilla'}
      className="max-w-lg"
    >
      <p className="pg-code">
        {template?.copy}
      </p>
      <p className="mt-3" style={{ fontSize: 'var(--pg-step--1)', color: 'var(--pg-muted)' }}>
        Cinco decisiones: género, emoción, instrumentación, tempo y estructura. Cambia una sola por iteración para
        poder comparar.
      </p>
      <p role="status" aria-live="polite" className="pg-note mt-3 empty:hidden" data-tone={statusTone}>
        {status}
      </p>
      <div className="mt-5 flex flex-wrap gap-3">
        <button type="button" className="pg-btn pg-btn-ghost" onClick={copyTemplate}>
          {copied ? <><Check size={15} /> Copiado</> : <><Copy size={15} /> Copiar prompt</>}
        </button>
        <a className="pg-btn pg-btn-primary" href={`/studio?prompt=${encodeURIComponent(template?.copy ?? '')}`}>
          Abrir en el estudio <ArrowRight size={15} />
        </a>
      </div>
    </Dialog>

    <Dialog open={showRegister} onClose={() => setShowRegister(false)} eyebrow="Inscripción segura" title="Activa tu acceso Pro" className="max-w-md">
      <div className="pg-card p-4">
        <div className="flex items-baseline justify-between gap-4">
          <span style={{ fontSize: 'var(--pg-step-0)' }}>Curso completo</span>
          <strong style={{ fontSize: 'var(--pg-step-2)', letterSpacing: '-0.03em' }}>{coursePrice}</strong>
        </div>
        <p className="mt-2" style={{ fontSize: 'var(--pg-step--1)', color: 'var(--pg-muted)' }}>
          Acceso a lecciones, prompts, ejercicios, audio, video e insignias.
        </p>
      </div>
      <form onSubmit={startCheckout} className="mt-5 flex flex-col gap-3">
        <label htmlFor="pg-email" style={{ fontSize: 'var(--pg-step--1)', color: 'var(--pg-text)' }}>
          Tu correo electrónico
        </label>
        <input
          id="pg-email"
          type="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="tu@correo.com"
          className="pg-field"
        />
        <button type="submit" className="pg-btn pg-btn-primary w-full">
          Continuar al pago <ArrowRight size={15} />
        </button>
        {/* Región viva montada siempre: `aria-live` solo anuncia lo que cambia
            DENTRO de la región, así que un <p> que nace junto con el mensaje se
            queda mudo para un lector de pantalla. Sin estado, `empty:hidden` le
            quita el hueco del flex. */}
        <p role="status" aria-live="polite" className="pg-note text-center empty:hidden" data-tone={statusTone}>
          {status}
        </p>
      </form>
      <p className="mt-4 text-center" style={{ fontSize: 'var(--pg-step--2)', color: 'var(--pg-muted)' }}>
        Pago procesado de forma segura por Stripe.
      </p>
      <div className="mt-5 border-t pt-5 text-center" style={{ borderColor: 'var(--pg-hairline)' }}>
        <p style={{ fontSize: 'var(--pg-step--1)', color: 'var(--pg-text)' }}>
          ¿Sólo quieres probar el estudio?
        </p>
        <Link href="/auth?mode=signup" className="pg-btn pg-btn-ghost pg-btn-sm mt-3" onClick={() => setShowRegister(false)}>
          Crear cuenta gratis, sin tarjeta
        </Link>
      </div>
    </Dialog>
  </main>
}
