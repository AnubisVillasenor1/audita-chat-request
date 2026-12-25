import os, sqlite3, uuid, json, threading, time
from pathlib import Path
from urllib.parse import urlparse
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

ROOT=Path(__file__).resolve().parent
DATA=Path(os.getenv('TAMV_DATA',str(ROOT/'data'))).resolve(); DATA.mkdir(parents=True,exist_ok=True)
DB=DATA/'music.sqlite3'
app=FastAPI(title='TAMV AI Music Studio MVP',version='0.1.0')
app.mount('/static',StaticFiles(directory=str(ROOT/'static')),name='static')

def connect():
 c=sqlite3.connect(DB,timeout=30);c.row_factory=sqlite3.Row;return c
with connect() as c:
 c.execute('CREATE TABLE IF NOT EXISTS tracks(id TEXT PRIMARY KEY,title TEXT NOT NULL,prompt TEXT NOT NULL,genre TEXT NOT NULL,mood TEXT NOT NULL,lyrics TEXT NOT NULL,instrumental INTEGER NOT NULL,duration INTEGER NOT NULL,status TEXT NOT NULL,error TEXT,audio_file TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP)')

class TrackIn(BaseModel):
 title:str=Field(min_length=1,max_length=100)
 prompt:str=Field(min_length=3,max_length=1500)
 genre:str=Field(default='electronic',max_length=80)
 mood:str=Field(default='uplifting',max_length=80)
 lyrics:str=Field(default='',max_length=10000)
 instrumental:bool=False
 duration:int=Field(default=30,ge=10,le=240)

def row(track_id):
 with connect() as c:
  r=c.execute('SELECT * FROM tracks WHERE id=?',(track_id,)).fetchone()
 return dict(r) if r else None

def update(track_id,**fields):
 with connect() as c:
  c.execute('UPDATE tracks SET '+','.join(f'{k}=?' for k in fields)+' WHERE id=?',(*fields.values(),track_id))

def run_generation(track_id):
 r=row(track_id);base=os.getenv('ACE_API_URL','').rstrip('/')
 if not base:
  update(track_id,status='needs_engine',error='Configura ACE_API_URL para activar generación real.');return
 try:
  parsed=urlparse(base)
  if parsed.scheme not in ('http','https') or not parsed.hostname: raise ValueError('ACE_API_URL inválida')
  headers={}
  if os.getenv('ACE_API_TOKEN'):headers['Authorization']='Bearer '+os.environ['ACE_API_TOKEN']
  payload={'prompt':', '.join([r['genre'],r['mood'],r['prompt']]),'lyrics':r['lyrics'],'instrumental':bool(r['instrumental']),'audio_duration':r['duration']}
  with httpx.Client(timeout=45,headers=headers) as client:
   response=client.post(base+'/release_task',json=payload);response.raise_for_status()
   body=response.json();task_id=body.get('data',{}).get('task_id') if isinstance(body.get('data'),dict) else body.get('task_id')
   if not task_id:raise ValueError('ACE-Step no devolvió task_id: '+str(body)[:300])
   deadline=time.monotonic()+900
   while time.monotonic()<deadline:
    time.sleep(4)
    q=client.post(base+'/query_result',json={'task_id_list':[task_id]});q.raise_for_status();result=q.json()
    entries=result.get('data',[])
    if isinstance(entries,dict):entries=entries.get('results',[])
    if not isinstance(entries,list) or not entries:continue
    item=entries[0];status=int(item.get('status',0))
    if status==2:raise ValueError('El motor rechazó la generación: '+str(item.get('error') or item.get('result'))[:300])
    if status!=1:continue
    content=item.get('result') or item.get('output') or []
    if isinstance(content,str):
     try:content=json.loads(content)
     except json.JSONDecodeError:content=[{'url':content}]
    if isinstance(content,dict):content=[content]
    if not content:raise ValueError('Resultado sin archivos')
    first=content[0];url=first if isinstance(first,str) else first.get('url') or first.get('audio_url') or first.get('path')
    if not url:raise ValueError('No se encontró URL de audio en el resultado')
    from urllib.parse import urljoin
    audio_url=urljoin(base+'/',url)
    target=urlparse(audio_url)
    if (target.scheme,target.hostname,target.port)!=(parsed.scheme,parsed.hostname,parsed.port):raise ValueError('URL de audio externa rechazada')
    audio=client.get(audio_url,timeout=180);audio.raise_for_status()
    if len(audio.content)>100*1024*1024:raise ValueError('Audio demasiado grande')
    kind=audio.headers.get('content-type','').lower()
    suffix='.wav' if 'wav' in kind else '.flac' if 'flac' in kind else '.mp3' if 'mpeg' in kind else '.bin'
    if suffix=='.bin':raise ValueError('El motor no devolvió un formato de audio reconocido')
    filename=track_id+suffix;(DATA/filename).write_bytes(audio.content)
    update(track_id,status='completed',audio_file=filename,error=None);return
   raise TimeoutError('Tiempo máximo de generación excedido')
 except Exception as exc:update(track_id,status='failed',error=str(exc)[:500])

@app.get('/')
def home():return FileResponse(ROOT/'static'/'index.html')
@app.get('/api/health')
def health():return {'ok':True,'engine_configured':bool(os.getenv('ACE_API_URL'))}
@app.post('/api/tracks',status_code=201)
def create(data:TrackIn):
 track_id=uuid.uuid4().hex
 with connect() as c:
  c.execute('INSERT INTO tracks(id,title,prompt,genre,mood,lyrics,instrumental,duration,status) VALUES(?,?,?,?,?,?,?,?,?)',(track_id,data.title,data.prompt,data.genre,data.mood,data.lyrics,int(data.instrumental),data.duration,'queued'))
 threading.Thread(target=run_generation,args=(track_id,),daemon=True).start()
 return row(track_id)
@app.get('/api/tracks')
def list_tracks():
 with connect() as c:return [dict(r) for r in c.execute('SELECT * FROM tracks ORDER BY created_at DESC LIMIT 100')]
@app.get('/api/tracks/{track_id}')
def get_track(track_id:str):
 r=row(track_id)
 if not r:raise HTTPException(404,'Pista no encontrada')
 return r
@app.get('/api/tracks/{track_id}/audio')
def get_audio(track_id:str):
 r=row(track_id)
 if not r or r['status']!='completed' or not r['audio_file']:raise HTTPException(404,'Audio no disponible')
 filename=Path(r['audio_file']).name
 if not filename.startswith(track_id):raise HTTPException(400,'Ruta inválida')
 return FileResponse(DATA/filename,filename=filename)
