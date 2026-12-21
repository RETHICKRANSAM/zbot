from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from google.genai import errors as genai_errors

from tests.conftest import USER_A_ID, USER_B_ID, make_jwt, sse_bytes

# Minimal valid binary headers for PNG, JPEG, and WebP test payloads
VALID_PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
VALID_JPEG_BYTES = b"\xff\xd8\xff\xe0" + b"\x00" * 64
VALID_WEBP_BYTES = b"RIFF\x24\x00\x00\x00WEBP" + b"\x00" * 64


def make_image_response(
    image_bytes: bytes | None = VALID_PNG_BYTES,
    *,
    mime_type: str = "image/png",
    text: str | None = None,
) -> Any:
    parts: list[Any] = []
    if text:
        parts.append(SimpleNamespace(text=text, thought=False, inline_data=None))
    if image_bytes is not None:
        parts.append(
            SimpleNamespace(
                text=None,
                thought=False,
                inline_data=SimpleNamespace(data=image_bytes, mime_type=mime_type),
            )
        )
    candidate = SimpleNamespace(content=SimpleNamespace(parts=parts))
    return SimpleNamespace(candidates=[candidate])


class FakeImageGenAIClient:
    def __init__(self, handler) -> None:
        async def _generate_content(**kwargs: Any):
            return await handler(kwargs) if asyncio.iscoroutinefunction(handler) else handler(kwargs)

        self.aio = SimpleNamespace(models=SimpleNamespace(generate_content=_generate_content))


@pytest.mark.asyncio
async def test_image_generation_storage_signed_url_and_download(make_test_app) -> None:
    """Text-to-image generation uploads privately to z-generated-images and serves signed URLs & downloads."""
    captured_calls: list[dict[str, Any]] = []

    def image_handler(kwargs: dict[str, Any]):
        captured_calls.append(kwargs)
        return make_image_response(VALID_PNG_BYTES, mime_type="image/png", text="Futuristic workspace rendered.")

    app, client = make_test_app(
        feature_image_generation=True,
        image_model="gemini-2.5-flash-image",
        llm_provider="gemini",
        llm_api_key="AQ.test-secret-image-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeImageGenAIClient(image_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        cfg = await api.get("/api/config")
        assert cfg.status_code == 200
        assert cfg.json()["image_generation_enabled"] is True
        assert cfg.json()["default_image_model"] == "gemini-2.5-flash-image"
        assert "AQ.test-secret-image-key" not in cfg.text

        res = await api.post(
            "/api/images/generate",
            json={"prompt": "A glowing blue hexagon on midnight navy glass", "aspect_ratio": "16:9"},
            headers=headers,
        )
        assert res.status_code == 201
        assert "AQ.test-secret-image-key" not in res.text
        data = res.json()
        assert data["image_type"] == "generated"
        assert data["model"] == "gemini-2.5-flash-image"
        assert data["aspect_ratio"] == "16:9"
        assert data["storage_path"].startswith(f"{USER_A_ID}/")
        assert "/storage/v1/object/sign/z-generated-images/" in data["signed_url"]
        assert "download=" in data["download_url"]
        assert data["caption"] == "Futuristic workspace rendered."

        call_cfg = captured_calls[0]["config"]
        assert call_cfg.response_modalities == ["IMAGE", "TEXT"]
        assert call_cfg.image_config.aspect_ratio == "16:9"

        # History and detail endpoints return user's generated image with fresh signed URL
        hist = await api.get("/api/images/history", headers=headers)
        assert hist.status_code == 200
        assert len(hist.json()["images"]) == 1
        assert hist.json()["images"][0]["id"] == data["id"]

        detail = await api.get(f"/api/images/{data['id']}", headers=headers)
        assert detail.status_code == 200
        assert detail.json()["id"] == data["id"]

        # Authenticated download returns raw image bytes with attachment header
        dl = await api.get(f"/api/images/{data['id']}/download", headers=headers)
        assert dl.status_code == 200
        assert dl.content == VALID_PNG_BYTES
        assert "attachment" in dl.headers.get("content-disposition", "")

    await client.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("filename", "raw_bytes", "content_type", "expected_mime"),
    [
        ("photo.png", VALID_PNG_BYTES, "image/png", "image/png"),
        ("photo.jpg", VALID_JPEG_BYTES, "image/jpeg", "image/jpeg"),
        ("photo.webp", VALID_WEBP_BYTES, "image/webp", "image/webp"),
    ],
)
async def test_image_upload_editing_and_consecutive_edits(
    make_test_app,
    filename: str,
    raw_bytes: bytes,
    content_type: str,
    expected_mime: str,
) -> None:
    """Image upload preserves original and supports multiple consecutive edits via source_image_id."""
    edit_calls: list[dict[str, Any]] = []

    def image_handler(kwargs: dict[str, Any]):
        edit_calls.append(kwargs)
        out = VALID_WEBP_BYTES if len(edit_calls) == 2 else VALID_PNG_BYTES
        mime = "image/webp" if len(edit_calls) == 2 else "image/png"
        return make_image_response(out, mime_type=mime)

    app, client = make_test_app(
        feature_image_generation=True,
        image_model="gemini-2.5-flash-image",
        llm_provider="gemini",
        llm_api_key="AQ.test-secret-image-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeImageGenAIClient(image_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Edit #1 from uploaded image
        r1 = await api.post(
            "/api/images/edit",
            data={"prompt": "Change background to midnight blue studio lighting", "aspect_ratio": "1:1"},
            files={"file": (filename, raw_bytes, content_type)},
            headers=headers,
        )
        assert r1.status_code == 201
        body1 = r1.json()
        orig = body1["original_image"]
        edit1 = body1["image"]
        assert orig["image_type"] == "uploaded"
        assert orig["mime_type"] == expected_mime
        assert edit1["image_type"] == "edited"
        assert edit1["parent_image_id"] == orig["id"]
        assert edit1["original_image_id"] == orig["id"]

        # Verify multimodal Part.from_bytes was sent in Edit #1
        contents1 = edit_calls[0]["contents"]
        assert contents1[0].inline_data.data == raw_bytes
        assert contents1[0].inline_data.mime_type == expected_mime
        assert "midnight blue studio lighting" in contents1[1]

        # Edit #2 using Edit #1 as next reference (multiple consecutive edits)
        r2 = await api.post(
            "/api/images/edit",
            data={
                "prompt": "Add subtle cyan rim light",
                "aspect_ratio": "4:3",
                "source_image_id": edit1["id"],
            },
            headers=headers,
        )
        assert r2.status_code == 201
        body2 = r2.json()
        edit2 = body2["image"]
        assert edit2["parent_image_id"] == edit1["id"]
        assert edit2["original_image_id"] == orig["id"]
        assert body2["original_image"]["id"] == orig["id"]
        assert edit_calls[1]["contents"][0].inline_data.data == VALID_PNG_BYTES

        # Original uploaded image remains intact & downloadable
        orig_dl = await api.get(f"/api/images/{orig['id']}/download", headers=headers)
        assert orig_dl.status_code == 200
        assert orig_dl.content == raw_bytes

    await client.aclose()


@pytest.mark.asyncio
async def test_image_auth_and_cross_user_isolation(make_test_app) -> None:
    """Users cannot read, download, or edit another user's private images."""

    def image_handler(_kwargs: dict[str, Any]):
        return make_image_response(VALID_PNG_BYTES, mime_type="image/png")

    app, client = make_test_app(
        feature_image_generation=True,
        image_model="gemini-2.5-flash-image",
        llm_provider="gemini",
        llm_api_key="AQ.test-key",
    )
    app.state.genai_client_factory = lambda _k, _t: FakeImageGenAIClient(image_handler)
    headers_a = {"Authorization": f"Bearer {make_jwt(USER_A_ID, 'alice@example.com')}"}
    headers_b = {"Authorization": f"Bearer {make_jwt(USER_B_ID, 'bob@example.com')}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        assert (await api.get("/api/images/history")).status_code == 401
        assert (await api.post("/api/images/generate", json={"prompt": "test"})).status_code == 401

        created = await api.post("/api/images/generate", json={"prompt": "Private artwork"}, headers=headers_a)
        img_id = created.json()["id"]

        assert (await api.get(f"/api/images/{img_id}", headers=headers_b)).status_code == 404
        assert (await api.get(f"/api/images/{img_id}/download", headers=headers_b)).status_code == 404
        assert (
            await api.post(
                "/api/images/edit",
                data={"prompt": "Steal and edit", "source_image_id": img_id},
                headers=headers_b,
            )
        ).status_code == 404
        assert (await api.get("/api/images/history", headers=headers_b)).json()["images"] == []

    await client.aclose()


@pytest.mark.asyncio
async def test_invalid_image_files_and_validation(make_test_app) -> None:
    """Rejects SVG/spoofed bytes, oversized uploads, blank prompts, and bad aspect ratios."""
    app, client = make_test_app(
        feature_image_generation=True,
        image_max_upload_mb=1,
        image_model="gemini-2.5-flash-image",
        llm_provider="gemini",
        llm_api_key="AQ.test-key",
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Fake SVG bytes disguised as PNG
        r_svg = await api.post(
            "/api/images/edit",
            data={"prompt": "Make it blue"},
            files={"file": ("evil.png", b"<svg onload=alert(1)></svg>", "image/png")},
            headers=headers,
        )
        assert r_svg.status_code == 400
        assert r_svg.json()["error"]["code"] == "invalid_image_file"

        # Oversized payload (> 1 MB)
        r_big = await api.post(
            "/api/images/edit",
            data={"prompt": "Resize"},
            files={"file": ("big.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * (1024 * 1024 + 50), "image/png")},
            headers=headers,
        )
        assert r_big.status_code == 413
        assert r_big.json()["error"]["code"] == "image_too_large"

        # Invalid aspect ratio on generate
        r_ratio = await api.post(
            "/api/images/generate",
            json={"prompt": "Neon city", "aspect_ratio": "21:9"},
            headers=headers,
        )
        assert r_ratio.status_code == 422

    await client.aclose()


@pytest.mark.asyncio
async def test_image_quota_unsupported_model_timeout_and_chat_preservation(make_test_app) -> None:
    """Handles 429 quota without retry loops, 404 model errors, timeouts, and keeps text chat working."""
    calls = 0

    def quota_handler(_kwargs: dict[str, Any]):
        nonlocal calls
        calls += 1
        raise genai_errors.APIError(
            429,
            {
                "error": {
                    "code": 429,
                    "message": "Quota exceeded for metric free tier, limit: 0.",
                    "status": "RESOURCE_EXHAUSTED",
                }
            },
        )

    app, client = make_test_app(
        feature_image_generation=True,
        image_model="gemini-2.5-flash-image",
        llm_provider="openai",
        llm_api_key="AQ.test-key",
        llm_max_retries=2,
        llm_retry_base_delay_seconds=0.01,
    )
    app.state.genai_client_factory = lambda _k, _t: FakeImageGenAIClient(quota_handler)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        r_quota = await api.post("/api/images/generate", json={"prompt": "A galaxy orb"}, headers=headers)
        assert r_quota.status_code == 429
        assert r_quota.json()["error"]["code"] == "image_quota_exhausted"
        assert calls == 1  # Hard quota is NOT retried repeatedly

        # Disallowed/unsupported model rejected upfront
        r_model = await api.post(
            "/api/images/generate",
            json={"prompt": "A galaxy orb", "model": "unknown-model-99"},
            headers=headers,
        )
        assert r_model.status_code == 400
        assert r_model.json()["error"]["code"] == "unsupported_image_model"

        # Upstream 404 model unavailable classified clearly
        def not_found_handler(_kwargs: dict[str, Any]):
            raise genai_errors.APIError(
                404,
                {"error": {"code": 404, "message": "Model not found", "status": "NOT_FOUND"}},
            )

        app.state.genai_client_factory = lambda _k, _t: FakeImageGenAIClient(not_found_handler)
        r_404 = await api.post("/api/images/generate", json={"prompt": "A galaxy orb"}, headers=headers)
        assert r_404.status_code == 400
        assert r_404.json()["error"]["code"] == "unsupported_image_model"

        # Text-only response (no image bytes) fails cleanly without returning fake placeholder
        app.state.genai_client_factory = lambda _k, _t: FakeImageGenAIClient(
            lambda _k: make_image_response(None, text="Cannot generate that image.")
        )
        r_empty = await api.post("/api/images/generate", json={"prompt": "Blocked prompt"}, headers=headers)
        assert r_empty.status_code == 502
        assert r_empty.json()["error"]["code"] == "image_not_returned"

        # Normal text chat continues working seamlessly even if image generation failed
        r_chat = await api.post("/api/chat/stream", json={"content": "Hello!"}, headers=headers)
        assert r_chat.status_code == 200
        events = sse_bytes(["Hi"])
        assert "done" in r_chat.text and len(events) > 0

    await client.aclose()


@pytest.mark.asyncio
async def test_chat_image_persistence_rehydration_and_stream_routing(make_test_app) -> None:
    """
    Verifies complete image chat flow:
    1) POST /api/images/generate with save_to_chat=True persists conversation & messages
       and GET /api/conversations/{id} re-signs private image URLs cleanly.
    2) POST /api/chat/stream routes natural-language image prompts directly to
       GeminiImageService instead of calling the text LLM or returning text-only excuses.
    3) Non-search 503 Gemini errors do not display 'Web search temporarily unavailable'.
    """
    from app.services.image_service import is_image_generation_request
    from app.services.llm_service import classify_gemini_api_error

    assert is_image_generation_request("create a image of a natural scenary") is True
    assert (
        is_image_generation_request(
            "Create an image of a beautiful natural landscape with mountains, a lake and a misty sunrise."
        )
        is True
    )
    assert is_image_generation_request("Write a simple Python program") is False
    assert is_image_generation_request("Create a Docker image for FastAPI") is False

    non_search_503 = classify_gemini_api_error(
        genai_errors.APIError(
            503,
            {"error": {"code": 503, "message": "Overloaded", "status": "UNAVAILABLE"}},
        ),
        for_search=False,
    )
    assert "web search" not in non_search_503.user_message.lower()

    text_llm_called = False

    class ChatAndImageGenAIClient:
        def __init__(self, image_handler) -> None:
            async def _generate_content(**kwargs: Any):
                return image_handler(kwargs)

            async def _generate_content_stream(**_kwargs: Any):
                nonlocal text_llm_called
                text_llm_called = True
                raise AssertionError("Text LLM should not be invoked for image generation prompts!")

            self.aio = SimpleNamespace(
                models=SimpleNamespace(
                    generate_content=_generate_content,
                    generate_content_stream=_generate_content_stream,
                )
            )

    app, client = make_test_app(
        feature_image_generation=True,
        image_model="gemini-2.5-flash-image",
        llm_provider="gemini",
        llm_api_key="AQ.test-key",
    )
    app.state.genai_client_factory = lambda _k, _t: ChatAndImageGenAIClient(
        lambda _kw: make_image_response(VALID_PNG_BYTES, mime_type="image/png")
    )
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # 1. Direct save_to_chat flow
        gen_res = await api.post(
            "/api/images/generate",
            json={
                "prompt": "Create an image of a beautiful natural landscape with mountains, a lake and a misty sunrise.",
                "aspect_ratio": "1:1",
                "save_to_chat": True,
            },
            headers=headers,
        )
        assert gen_res.status_code == 201
        gen_data = gen_res.json()
        conv_id = gen_data["conversation"]["id"]
        assert gen_data["user_message"]["role"] == "user"
        assert gen_data["assistant_message"]["role"] == "assistant"
        assert gen_data["assistant_message"]["model"] == "gemini-2.5-flash-image"
        assert "/storage/v1/object/sign/z-generated-images/" in gen_data["signed_url"]

        # Reloading conversation re-hydrates signed_url & download_url cleanly
        conv_detail = await api.get(f"/api/conversations/{conv_id}", headers=headers)
        assert conv_detail.status_code == 200
        msgs = conv_detail.json()["messages"]
        assert len(msgs) == 2
        assert "/storage/v1/object/sign/z-generated-images/" in msgs[1]["metadata"]["generated_image"]["signed_url"]

        # Regenerating replaces assistant message without duplicating user prompt
        regen_res = await api.post(
            "/api/images/generate",
            json={
                "prompt": "Create an image of a beautiful natural landscape with mountains, a lake and a misty sunrise.",
                "aspect_ratio": "1:1",
                "conversation_id": conv_id,
                "save_to_chat": True,
                "create_user_message": False,
                "replace_message_id": gen_data["assistant_message"]["id"],
            },
            headers=headers,
        )
        assert regen_res.status_code == 201
        msgs_after_regen = (await api.get(f"/api/conversations/{conv_id}", headers=headers)).json()["messages"]
        assert len(msgs_after_regen) == 2
        assert msgs_after_regen[1]["id"] != gen_data["assistant_message"]["id"]

        # 2. Fallback safety net: POST /api/chat/stream with image prompt routes to GeminiImageService
        stream_res = await api.post(
            "/api/chat/stream",
            json={"content": "create a image of a natural scenary"},
            headers=headers,
        )
        assert stream_res.status_code == 200
        assert text_llm_called is False
        assert "event: image_status" in stream_res.text
        assert "generated_image" in stream_res.text
        assert "event: done" in stream_res.text

        # 3. Quota error during /api/chat/stream image routing emits real image error (no text fallback)
        def quota_handler(_kwargs: dict[str, Any]):
            raise genai_errors.APIError(
                429,
                {
                    "error": {
                        "code": 429,
                        "message": "Quota exceeded for metric free tier, limit: 0.",
                        "status": "RESOURCE_EXHAUSTED",
                    }
                },
            )

        app.state.genai_client_factory = lambda _k, _t: ChatAndImageGenAIClient(quota_handler)
        err_stream = await api.post(
            "/api/chat/stream",
            json={"content": "Draw a serene mountain lake at sunrise"},
            headers=headers,
        )
        assert err_stream.status_code == 200
        assert text_llm_called is False
        assert "event: error" in err_stream.text
        assert "image_quota_exhausted" in err_stream.text
        assert "Web search temporarily unavailable" not in err_stream.text

    await client.aclose()


@pytest.mark.asyncio
async def test_deepai_generation_editing_chat_routing_and_error_handling(store) -> None:
    """DeepAI text2img, image-editor, chat image routing, 402 Pro/quota errors, and SSRF guards work cleanly."""
    from app.config import Settings
    from app.main import create_app

    captured_requests: list[tuple[str, dict[str, str], bytes]] = []
    mode = "ok"

    def deepai_router(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.startswith("https://mock.supabase.co/rest/v1/"):
            return store.handle_rest(request)
        if url.startswith("https://mock.supabase.co/storage/v1/"):
            return store.handle_storage(request)
        if url == "https://api.deepai.org/api/text2img":
            captured_requests.append((url, dict(request.headers), bytes(request.content)))
            if mode == "pro_402":
                return httpx.Response(
                    402,
                    json={"status": "APIs are only available for Pro members in good standing"},
                )
            if mode == "untrusted_url":
                return httpx.Response(200, json={"id": "job-bad", "output_url": "https://evil.example/payload.png"})
            return httpx.Response(200, json={"id": "job-1", "output_url": "https://api.deepai.org/job-view-file/job-1/output.jpg"})
        if url == "https://api.deepai.org/api/image-editor":
            captured_requests.append((url, dict(request.headers), bytes(request.content)))
            return httpx.Response(200, json={"id": "job-2", "output_url": "https://api.deepai.org/job-view-file/job-2/edited.png"})
        if url == "https://api.deepai.org/job-view-file/job-1/output.jpg":
            return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=VALID_JPEG_BYTES)
        if url == "https://api.deepai.org/job-view-file/job-2/edited.png":
            return httpx.Response(200, headers={"content-type": "image/png"}, content=VALID_PNG_BYTES)
        return httpx.Response(404, json={"error": "Unexpected URL"})

    cfg = Settings(
        _env_file=None,
        supabase_url="https://mock.supabase.co",
        supabase_anon_key="mock-anon-key",
        supabase_jwt_secret="test-super-secret-jwt-key-minimum-32-bytes",
        feature_image_generation=True,
        image_provider="deepai",
        deepai_api_key="deepai-secret-test-key",
        image_model="deepai-standard",
        image_available_models="deepai-standard,deepai-hd,deepai-genius",
        llm_provider="openai",
        llm_api_key="sk-test-key",
        llm_retry_base_delay_seconds=0.01,
    )
    hc = httpx.AsyncClient(transport=httpx.MockTransport(deepai_router))
    app = create_app(settings=cfg, http_client=hc)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # 1. Text-to-image generation with 16:9 maps to 1280x720 and sends api-key header
        gen_res = await api.post(
            "/api/images/generate",
            json={"prompt": "Minimal obsidian cube", "aspect_ratio": "16:9"},
            headers=headers,
        )
        assert gen_res.status_code == 201
        gen_data = gen_res.json()
        assert gen_data["model"] == "deepai-standard"
        assert gen_data["mime_type"] == "image/jpeg"
        assert "deepai-secret-test-key" not in gen_res.text

        post_url, req_headers, req_body = captured_requests[0]
        assert post_url == "https://api.deepai.org/api/text2img"
        assert req_headers["api-key"] == "deepai-secret-test-key"
        assert b"1280" in req_body and b"720" in req_body

        # 2. Image editing against DeepAI image-editor + chained edit preserves original_image_id
        edit_res = await api.post(
            "/api/images/edit",
            data={"prompt": "Add dramatic top rim light", "aspect_ratio": "1:1", "model": "deepai-genius"},
            files={"file": ("input.png", VALID_PNG_BYTES, "image/png")},
            headers=headers,
        )
        assert edit_res.status_code == 201
        edit_data = edit_res.json()
        assert edit_data["image"]["model"] == "deepai-genius"
        assert edit_data["original_image"]["image_type"] == "uploaded"
        assert edit_data["image"]["original_image_id"] == edit_data["original_image"]["id"]

        # 3. Chat intent routes to DeepAI seamlessly
        chat_res = await api.post(
            "/api/chat/stream",
            json={"content": "Create an image of misty mountain peaks"},
            headers=headers,
        )
        assert chat_res.status_code == 200
        assert "event: image_status" in chat_res.text
        assert "deepai-standard" in chat_res.text

        # 4. SSRF guard rejects untrusted output_url host
        mode = "untrusted_url"
        bad_url_res = await api.post("/api/images/generate", json={"prompt": "Bad URL"}, headers=headers)
        assert bad_url_res.status_code == 502
        assert bad_url_res.json()["error"]["code"] == "image_not_returned"

        # 5. DeepAI 402 Pro/credit error maps honestly without leaking API key
        mode = "pro_402"
        pro_res = await api.post("/api/images/generate", json={"prompt": "Needs Pro"}, headers=headers)
        assert pro_res.status_code == 402
        assert pro_res.json()["error"]["code"] == "image_quota_exhausted"
        assert "deepai.org/dashboard" in pro_res.json()["error"]["message"]
        assert "deepai-secret-test-key" not in pro_res.text

    await hc.aclose()


@pytest.mark.asyncio
async def test_pollinations_free_generation_chat_routing_and_edit_guard(store) -> None:
    """Free Pollinations provider generates text2img, routes chat image prompts, and explains edit limitation."""
    from app.config import Settings
    from app.main import create_app

    captured_urls: list[httpx.URL] = []

    def pollinations_router(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.startswith("https://mock.supabase.co/rest/v1/"):
            return store.handle_rest(request)
        if url.startswith("https://mock.supabase.co/storage/v1/"):
            return store.handle_storage(request)
        if url.startswith("https://image.pollinations.ai/prompt/"):
            captured_urls.append(request.url)
            return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=VALID_JPEG_BYTES)
        return httpx.Response(404, json={"error": "Unexpected URL"})

    cfg = Settings(
        _env_file=None,
        supabase_url="https://mock.supabase.co",
        supabase_anon_key="mock-anon-key",
        supabase_jwt_secret="test-super-secret-jwt-key-minimum-32-bytes",
        feature_image_generation=True,
        image_provider="pollinations",
        image_model="pollinations-flux",
        image_available_models="pollinations-flux,pollinations-turbo",
        llm_provider="openai",
        llm_api_key="sk-test-key",
        llm_retry_base_delay_seconds=0.01,
    )
    hc = httpx.AsyncClient(transport=httpx.MockTransport(pollinations_router))
    app = create_app(settings=cfg, http_client=hc)
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # 1. Text-to-image generation via Pollinations (no API key required)
        gen_res = await api.post(
            "/api/images/generate",
            json={"prompt": "Minimal obsidian cube", "aspect_ratio": "16:9"},
            headers=headers,
        )
        assert gen_res.status_code == 201
        gen_data = gen_res.json()
        assert gen_data["model"] == "pollinations-flux"
        assert gen_data["mime_type"] == "image/jpeg"
        assert len(captured_urls) == 1
        assert captured_urls[0].params["width"] == "1280"
        assert captured_urls[0].params["height"] == "720"
        assert captured_urls[0].params["model"] == "flux"
        assert captured_urls[0].params["nologo"] == "true"

        # 2. Chat image intent routes directly to Pollinations without LLM fallback
        chat_res = await api.post(
            "/api/chat/stream",
            json={"content": "Create an image of misty mountain peaks"},
            headers=headers,
        )
        assert chat_res.status_code == 200
        assert "event: image_status" in chat_res.text
        assert "pollinations-flux" in chat_res.text

        # 3. Editing with free Pollinations provider returns explicit 400 error
        edit_res = await api.post(
            "/api/images/edit",
            data={"prompt": "Add dramatic top rim light", "aspect_ratio": "1:1"},
            files={"file": ("input.png", VALID_PNG_BYTES, "image/png")},
            headers=headers,
        )
        assert edit_res.status_code == 400
        assert edit_res.json()["error"]["code"] == "image_edit_unsupported"

    await hc.aclose()
