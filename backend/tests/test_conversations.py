from __future__ import annotations

import httpx
import pytest

from tests.conftest import USER_A_ID, USER_B_ID, make_jwt


@pytest.mark.asyncio
async def test_conversation_crud_search_and_user_isolation(make_test_app) -> None:
    """F4 + Privacy: Create, search, rename, delete persist; User B cannot see or edit User A chats."""
    app, client = make_test_app()
    token_a = make_jwt(USER_A_ID, "alice@example.com")
    token_b = make_jwt(USER_B_ID, "bob@example.com")
    headers_a = {"Authorization": f"Bearer {token_a}"}
    headers_b = {"Authorization": f"Bearer {token_b}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # User A creates two conversations
        c1 = await api.post("/api/conversations", json={"title": "Python Sorting Help"}, headers=headers_a)
        assert c1.status_code == 201
        c1_id = c1.json()["id"]

        c2 = await api.post("/api/conversations", json={"title": "SQL Indexing Notes"}, headers=headers_a)
        assert c2.status_code == 201

        # Search filters correctly
        search = await api.get("/api/conversations", params={"q": "python"}, headers=headers_a)
        assert search.status_code == 200
        assert len(search.json()) == 1
        assert search.json()[0]["id"] == c1_id

        # Rename persists
        renamed = await api.patch(
            f"/api/conversations/{c1_id}",
            json={"title": "Python Quicksort Guide"},
            headers=headers_a,
        )
        assert renamed.status_code == 200
        assert renamed.json()["title"] == "Python Quicksort Guide"

        detail = await api.get(f"/api/conversations/{c1_id}", headers=headers_a)
        assert detail.status_code == 200
        assert detail.json()["conversation"]["title"] == "Python Quicksort Guide"

        # User B isolation: cannot list, read, rename, or delete User A's conversations
        list_b = await api.get("/api/conversations", headers=headers_b)
        assert list_b.status_code == 200
        assert list_b.json() == []

        assert (await api.get(f"/api/conversations/{c1_id}", headers=headers_b)).status_code == 404
        assert (
            await api.patch(f"/api/conversations/{c1_id}", json={"title": "Hacked"}, headers=headers_b)
        ).status_code == 404
        assert (await api.delete(f"/api/conversations/{c1_id}", headers=headers_b)).status_code == 404

        # User A deletes conversation
        deleted = await api.delete(f"/api/conversations/{c1_id}", headers=headers_a)
        assert deleted.status_code == 204
        assert (await api.get(f"/api/conversations/{c1_id}", headers=headers_a)).status_code == 404

    await client.aclose()
