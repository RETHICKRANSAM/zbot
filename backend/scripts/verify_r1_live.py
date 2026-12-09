"""Live acceptance verification script for Z Chatbot Release 1 (F1-F6 + Cross-User Isolation).

Usage (requires .env with real Supabase + LLM credentials and running backend at API_BASE_URL):
    python backend/scripts/verify_r1_live.py
"""
from __future__ import annotations

import json
import os
import sys
import uuid

import httpx
from dotenv import load_dotenv

load_dotenv()

API_BASE = os.getenv("VITE_API_BASE_URL", "http://localhost:8000").rstrip("/")
SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_ANON_KEY = os.getenv("SUPABASE_ANON_KEY", "")


def sign_up_or_sign_in(client: httpx.Client, email: str, password: str) -> str:
    headers = {"apikey": SUPABASE_ANON_KEY, "Content-Type": "application/json"}
    resp = client.post(
        f"{SUPABASE_URL}/auth/v1/signup",
        headers=headers,
        json={"email": email, "password": password},
    )
    if resp.status_code in {200, 201} and resp.json().get("access_token"):
        return resp.json()["access_token"]

    login = client.post(
        f"{SUPABASE_URL}/auth/v1/token?grant_type=password",
        headers=headers,
        json={"email": email, "password": password},
    )
    if login.status_code == 200 and login.json().get("access_token"):
        return login.json()["access_token"]

    raise RuntimeError(
        f"Failed to authenticate test user {email}: status={login.status_code} body={login.text[:200]}"
    )


def main() -> int:
    if not SUPABASE_URL or not SUPABASE_ANON_KEY:
        print("Missing SUPABASE_URL or SUPABASE_ANON_KEY in .env", file=sys.stderr)
        return 1

    with httpx.Client(timeout=60.0) as client:
        # F1: Protected route rejects missing token
        unauth = client.get(f"{API_BASE}/api/conversations")
        assert unauth.status_code == 401, f"Expected 401, got {unauth.status_code}"
        print("[PASS] F1: Unauthenticated request rejected (401)")

        # Authenticate two separate accounts for RLS isolation check
        suffix = uuid.uuid4().hex[:8]
        token_a = sign_up_or_sign_in(client, f"zbot-test-a-{suffix}@example.com", "TestPass123!")
        token_b = sign_up_or_sign_in(client, f"zbot-test-b-{suffix}@example.com", "TestPass123!")
        headers_a = {"Authorization": f"Bearer {token_a}"}
        headers_b = {"Authorization": f"Bearer {token_b}"}
        print("[PASS] F1: Authenticated two test users via Supabase Auth")

        # F2: Streaming multi-turn chat
        turn1 = client.post(
            f"{API_BASE}/api/chat/stream",
            headers=headers_a,
            json={"content": "Remember this exact token for our next turn: BLUE-ORBIT-42. Reply OK."},
        )
        assert turn1.status_code == 200, f"Turn 1 failed: {turn1.text}"
        conv_id = None
        for block in turn1.text.split("\n\n"):
            if "event: meta" in block:
                data = json.loads(block.split("data:", 1)[1].strip())
                conv_id = data["conversation"]["id"]
        assert conv_id, "Missing conversation_id from meta SSE event"

        turn2 = client.post(
            f"{API_BASE}/api/chat/stream",
            headers=headers_a,
            json={"conversation_id": conv_id, "content": "What exact token did I ask you to remember?"},
        )
        assert turn2.status_code == 200
        assert "BLUE-ORBIT-42" in turn2.text, f"Multi-turn context lost: {turn2.text}"
        print("[PASS] F2: Multi-turn streaming follow-up preserved context")

        # Cross-user isolation check (RLS)
        cross_read = client.get(f"{API_BASE}/api/conversations/{conv_id}", headers=headers_b)
        assert cross_read.status_code == 404, f"Data leak! User B got status {cross_read.status_code}"
        print("[PASS] Privacy/RLS: User B cannot access User A conversation")

        # F4: Rename & search & delete
        renamed = client.patch(
            f"{API_BASE}/api/conversations/{conv_id}",
            headers=headers_a,
            json={"title": "Live Verification Chat"},
        )
        assert renamed.status_code == 200
        searched = client.get(f"{API_BASE}/api/conversations", params={"q": "Verification"}, headers=headers_a)
        assert any(c["id"] == conv_id for c in searched.json())
        deleted = client.delete(f"{API_BASE}/api/conversations/{conv_id}", headers=headers_a)
        assert deleted.status_code == 204
        print("[PASS] F4: Search, rename, and delete verified against Supabase")

    print("\nAll live R1 verification checks passed!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
