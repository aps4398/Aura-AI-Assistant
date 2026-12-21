from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)


def test_health_endpoint():
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert "geminiConfigured" in body
    assert "activeSessions" in body


def test_models_endpoint():
    res = client.get("/api/models")
    assert res.status_code == 200
    models = res.json()["models"]
    assert any(m["id"] == "gemini-4-live" for m in models)
    assert any(m["id"] == "gemini-helium" for m in models)


def test_chat_validation_rejects_empty_message():
    res = client.post("/api/chat", json={"message": ""})
    assert res.status_code == 422
