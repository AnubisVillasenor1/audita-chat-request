from fastapi.testclient import TestClient
from app import app
client=TestClient(app)
def test_health():assert client.get('/api/health').status_code==200
def test_validation():assert client.post('/api/tracks',json={'title':'a','prompt':'x'}).status_code==422
def test_missing_track():assert client.get('/api/tracks/not-real').status_code==404
def test_home():assert 'TAMV AI Music Studio' in client.get('/').text
