# Play & Go by TAMV ONLINE — auditoría independiente de las 25 capacidades de música con IA

**Repositorio:** `AnubisVillasenor1/audita-chat-request`  
**Rama de trabajo:** `feat/ai-music-platforms-25-audit`  
**Fecha:** 26 de diciembre de 2026  
**Alcance:** inspección estática del código disponible en `main` y primera implementación de un registro de capacidades verificable. No equivale a una auditoría dinámica ni a certificación de producción.

## 1. Resumen ejecutivo

Play & Go es una plataforma educativa y creativa para música con IA, no solamente un wrapper de un proveedor musical. El repositorio documenta un curso de 16 sesiones en cinco módulos, un laboratorio técnico adicional, un compositor local con Tone.js, análisis DSP, un planificador multiagente determinista, un servicio opcional TAMV-AudioCore y generación remota asíncrona con proveedores externos.

La base permite evolucionar hacia un estudio integrado, pero las 25 capacidades no están completas ni comparten todavía un contrato único de extremo a extremo. El endpoint nuevo `GET /api/music/capabilities` y `lib/music/capabilities.ts` hacen visible esa diferencia de forma explícita, sin exponer secretos.

**Estado de evidencia:** revisión estática del código y documentación de `main`; la nueva rama añade un registro de capacidades. No se ejecutaron `pnpm install`, typecheck, build, pruebas E2E, migraciones remotas ni llamadas facturables a proveedores en este entorno. No declarar READY para producción hasta completar esas verificaciones.

## 2. Componentes observados

| Componente | Evidencia de repositorio | Lectura técnica |
|---|---|---|
| Curso y lecciones | `lib/course.ts`, `app/curso/` | Contenido curricular servido por Next.js. |
| Compositor y motor local | `lib/music/engine.ts`, `lib/music/arrangement.ts`, `lib/music/genres.ts` | Generación determinista de arreglos y síntesis en navegador; no equivale a generación de voces humanas. |
| Hook & Bridge | `lib/music/hook-bridge.ts`, `app/crear/` | Traduce ideas a parámetros y rutas de aprendizaje; no es por sí mismo un modelo generativo remoto. |
| Orquestación | `lib/music/multiagent.ts` | Plan multiagente basado en reglas, identificado honestamente como `source: 'rules'`. |
| DSP | `lib/music/analysis-core.mjs`, `app/api/music/analyze/route.ts` | Análisis espectral y proxy a servicio externo opcional. |
| Audio nativo | `native/tamv-audiocore/`, `services/audiocore/` | Servicio independiente; no debe asumirse ejecutable dentro de Vercel Functions. |
| Generación remota | `app/api/generate/route.ts`, `lib/music/providers/index.ts` y adaptadores | Flujo de canción persistida, cuotas, proveedor y callback. La disponibilidad depende de credenciales y contrato externo. |
| Callback | `app/api/generate/callback/route.ts` | Verifica firma/ticket y aplica transiciones de estado en una transacción. |
| Tareas | `lib/music/task-store.ts` | El mapa de tareas es memoria de proceso; no debe ser fuente de verdad en despliegues serverless. La fila de canción debe ser la fuente persistente. |
| Persistencia | `lib/db/schema.ts`, migraciones Supabase/Neon documentadas | Hay persistencia de canciones y cuentas, pero el historial del repositorio no demuestra por sí solo qué migraciones están aplicadas en cada base. |
| Pagos y derechos | `app/api/checkout/`, `app/api/stripe/`, documentación de despliegue | Requieren secretos válidos, webhook montado y pruebas de staging. |

## 3. Hallazgos y riesgos prioritarios

### P0 — Bloqueantes antes de producción

1. **Configuración de proveedor y contrato real.** La presencia de una variable de entorno no prueba que el modelo seleccionado acepte los campos enviados, entregue audio o notifique callbacks correctamente. Mantener los fallos cerrados y probar cada proveedor con credenciales de staging.
2. **Migraciones y separación de entornos.** Verificar el historial aplicado en la base correcta. Preview/Development deben usar base y claves de prueba separadas de Production.
3. **Seguridad de callbacks.** Mantener firma HMAC, expiración, nonce de un solo uso y transiciones idempotentes. Añadir pruebas de replay, payload manipulado, URL inválida, expiración y fallo transaccional.
4. **Ciclo de vida del audio.** Una URL externa no garantiza almacenamiento permanente, control de acceso, CORS ni disponibilidad. Implementar importación segura al storage propio con límites de tamaño, validación de MIME, timeout y bloqueo de destinos privados para evitar SSRF.
5. **Derechos por artefacto.** Guardar proveedor/modelo, fecha, términos/licencia aplicable, prompt, consentimiento sobre material de referencia, hash del archivo y versión de términos. No inferir titularidad exclusiva por haber pagado una suscripción.

### P1 — Integridad y escalabilidad

6. **Tareas persistentes.** El `Map` de `task-store.ts` se pierde al reiniciar y no coordina múltiples instancias. Persistir estado, intentos, errores normalizados, timestamps, idempotency key y coste en base de datos o cola duradera.
7. **Estados normalizados.** Definir una máquina de estados única: `queued → submitted → processing → storing → ready`, con ramas `failed`, `cancelled` y `expired`; impedir regresiones y doble cobro.
8. **Presupuesto y cuotas.** Reserva atómica, devolución idempotente, coste real por proveedor/modelo y límite diario/mensual por usuario.
9. **Almacenamiento/versiones.** Cada render, remix y exportación debe ser un artefacto inmutable con versión, hash, formato, metadatos y vínculo a la canción original.
10. **Observabilidad.** Correlation ID, métricas de latencia, tasa de error, coste, callbacks retrasados y disponibilidad; no registrar claves, letras privadas ni tokens en logs.

### P2 — Producto y experiencia

11. La UI debe distinguir claramente motor local determinista, proveedor generativo remoto y funciones no disponibles.
12. Los controles avanzados deben mostrarse solo cuando el proveedor/modelo seleccionado los soporte.
13. Los usuarios deben poder cancelar, reintentar, comparar versiones y descargar/exportar en formatos explícitamente admitidos.
14. La generación musical debe ser accesible: estados de progreso, mensajes de error accionables, navegación por teclado y controles móviles.
15. Las métricas de progreso del curso deben mantenerse separadas de los derechos comerciales y del estado de producción de una canción.

## 4. Matriz de las 25 capacidades

Los estados de esta tabla se sirven también desde `GET /api/music/capabilities`. Significado:

- **Implementado:** hay evidencia de una función concreta en el código existente.
- **Parcial:** existe una parte funcional, pero no la capacidad profesional completa o no se ha verificado de extremo a extremo.
- **Requiere proveedor:** la ruta depende de credenciales/modelo externo; el estado no implica que la API remota esté disponible.
- **No implementado:** no se encontró un flujo integrado suficiente para declarar la función.

| # | Capacidad | Estado inicial | Trabajo necesario para cerrar |
|---:|---|---|---|
| 1 | Canciones completas | Parcial / requiere proveedor | Pruebas reales por proveedor, voz, estructura, callbacks y archivo final. |
| 2 | Texto a música | Parcial / requiere proveedor | Contrato de prompt por modelo y pruebas de resultados. |
| 3 | Voces cantadas | Requiere proveedor | Adaptadores que soporten voz; verificar idioma, calidad y licencia. |
| 4 | Multilingüe | Parcial | Matriz de idiomas y pruebas de pronunciación por modelo. |
| 5 | Letras | Parcial | Generación/revisión lírica, estructura, versionado y controles de contenido. |
| 6 | Género/estilo | Implementado en motor local | Mapear perfiles locales a parámetros de cada proveedor. |
| 7 | Tempo/ritmo | Implementado en motor local | Validar BPM real de audio remoto y no solo el parámetro enviado. |
| 8 | Instrumentales | Parcial | Generación remota instrumental, validación y render local coherente. |
| 9 | Separación de stems | No implementado en API principal | Integrar separador, persistir cada stem y validar calidad. |
| 10 | Remix/variaciones | Parcial | Versiones derivadas, semilla, referencia, derechos y comparador A/B. |
| 11 | Edición por secciones | No implementado | Editor no destructivo, regiones y render de reemplazo. |
| 12 | Extensión de audio | Parcial | Adaptadores específicos y continuidad de tempo/tonalidad. |
| 13 | Audio de referencia | No implementado | Upload seguro, consentimiento, análisis y conditioning compatible. |
| 14 | Exportación | Parcial | WAV/MP3 según proveedor, metadata, firma y expiración de URL. |
| 15 | Multipista | Parcial | Edición de pistas, automatización y exportación consolidada. |
| 16 | Masterización | Parcial | Medición integrada, true peak fiable, LUFS y render de máster. |
| 17 | Sincronización con vídeo | No implementado | Timeline audiovisual, marcadores, duración y exportación sincronizada. |
| 18 | Bandas sonoras | Parcial | Editor por escenas y sincronización con eventos narrativos. |
| 19 | Conversión vocal | No implementado | Proveedor autorizado, consentimiento y protección contra suplantación. |
| 20 | MIDI | Parcial | Exportación MIDI estándar, tempo, compases y validación en DAW. |
| 21 | Licencia comercial | Parcial | Evidencia de términos por resultado y bloqueo de usos no autorizados. |
| 22 | Procedencia/PI | Parcial | Hash, proveedor, modelo, origen de referencias y registro de consentimiento. |
| 23 | Biblioteca/colaboración | Parcial | Versiones, permisos, compartición, historial y concurrencia. |
| 24 | API | Implementado parcialmente | Contratos versionados, auth, cuotas, idempotencia, límites y documentación. |
| 25 | Costes/cuotas | Parcial | Medición por tarea, conciliación, presupuesto y alertas de consumo. |

## 5. Arquitectura de destino

La implementación completa debe mantener una única fuente de verdad y separar las responsabilidades:

1. **UI/Studio:** composición, selección de proveedor, edición y estado de tareas.
2. **Music Orchestrator:** valida la solicitud, decide el motor, aplica políticas y selecciona el adaptador.
3. **Provider adapters:** contratos específicos por proveedor; no asumir que Suno, Replicate, fal.ai y Hugging Face tienen capacidades idénticas.
4. **Durable job store:** estado, reintentos, idempotencia, costes y errores.
5. **Artifact pipeline:** importar audio a almacenamiento propio, validar archivo, generar hash y crear versiones.
6. **DSP pipeline:** análisis, stems, normalización, medición y masterización; servicio nativo desplegado por separado si se necesita.
7. **Rights ledger:** licencia aplicable, consentimiento, procedencia y hash por artefacto.
8. **Billing/quota:** reserva y conciliación idempotentes.
9. **Observability:** logs estructurados sin secretos, métricas y alertas.
10. **Readiness:** endpoint que informa qué está configurado, sin filtrar credenciales.

## 6. Implementación incluida en esta rama

- `lib/music/capabilities.ts`: registro tipado de las 25 capacidades, con estados explícitos y detección de configuración sin exponer valores secretos.
- `app/api/music/capabilities/route.ts`: endpoint de solo lectura `GET /api/music/capabilities`, no cacheado, para que UI, soporte y despliegue consuman el mismo contrato.
- Este documento independiente: panorama del proyecto, riesgos, matriz de capacidades y ruta de cierre.

Esta primera entrega no modifica los endpoints de generación existentes ni introduce migraciones destructivas. El endpoint de capacidades no ejecuta pruebas de audio ni sustituye el health check del proveedor.

## 7. Verificación requerida antes de declarar producción

Desde un checkout limpio de la rama:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
node scripts/verify-audio-core.mjs
```

Después, en un entorno de staging aislado:

- probar `GET /api/music/capabilities` y confirmar que no devuelve valores secretos;
- probar generación local y generación remota con cuentas de prueba;
- verificar callbacks válidos, firmas incorrectas, replay y expiración;
- confirmar persistencia después de reiniciar una instancia;
- verificar almacenamiento y descarga de audio;
- comprobar reserva/devolución de cuotas y ausencia de doble cobro;
- aplicar migraciones únicamente después de cotejar el historial de la base de staging;
- realizar pruebas E2E de sesión, biblioteca, exportación y licencia.

## 8. Criterio de aceptación

Una característica solo se marcará como **implementada y probada** cuando exista código, prueba automatizada, evidencia de integración y un resultado observable en staging. Una variable presente o una respuesta HTTP 200 no es suficiente. La producción requiere además configuración segura, migraciones verificadas, observabilidad, reversión y revisión de derechos de cada proveedor.
