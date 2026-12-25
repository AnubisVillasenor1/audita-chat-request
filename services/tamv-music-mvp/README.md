# TAMV AI Music Studio · MVP 0.1

Aplicación local con interfaz web, trabajos de generación, biblioteca SQLite, reproducción y descarga de audio. **No simula audio**: requiere un servidor ACE-Step 1.5 compatible con su API HTTP para producir música.

## Inicio

```bash
cd tamv_music_mvp
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
pip install -r requirements.txt
export ACE_API_URL=http://127.0.0.1:8001  # Windows PowerShell: $env:ACE_API_URL='http://127.0.0.1:8001'
uvicorn app:app --host 127.0.0.1 --port 8000
```

Abrir http://127.0.0.1:8000. Documentación API: http://127.0.0.1:8000/docs.

El servidor ACE-Step 1.5 se instala y arranca **por separado**, según su documentación oficial: https://github.com/ace-step/ACE-Step-1.5/blob/main/docs/en/API.md

Opcional: `ACE_API_TOKEN` para autenticación del motor, `TAMV_DATA` para ubicación de SQLite y archivos.

## API
- `GET /api/health`
- `POST /api/tracks` (JSON: title, prompt, genre, mood, lyrics, instrumental, duration)
- `GET /api/tracks`
- `GET /api/tracks/{id}`
- `GET /api/tracks/{id}/audio`

## Límites
- El adaptador sigue `release_task`, `query_result` y descarga de audio del API ACE-Step. El formato exacto de resultados puede variar entre versiones; verificar con el servidor instalado.
- Trabajos en hilos de proceso: no recuperan tareas tras reinicio. No hay autenticación multiusuario ni cuotas. No desplegar públicamente sin añadir seguridad, workers persistentes y control de acceso.
- No se incluyen pesos de modelos ni se ha probado la generación contra una GPU/servidor ACE-Step en este entorno.
- Para pruebas: `pytest -q`.
