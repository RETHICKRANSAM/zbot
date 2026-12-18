from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app.config import Settings
from app.services.chat_service import resolve_effective_model_config, resolve_effective_voice_config
from app.services.image_service import is_image_generation_request
from app.services.llm_service import is_contextual_followup, should_use_google_search
from app.services.multilingual_service import (
    analyze_message_style,
    analyze_multilingual_turn,
    build_voice_style_guidance,
    classify_voice_transcript,
    detect_explicit_language_preference,
    normalize_language_code,
)
from tests.conftest import USER_A_ID, make_jwt


class CapturingGeminiClient:
    """Captures exact Gemini system_instruction & contents sent without mutating user prompts."""

    def __init__(self, reply_by_turn: list[str]) -> None:
        self.calls: list[dict[str, Any]] = []
        self._replies = list(reply_by_turn)

        async def _generate_content_stream(**kwargs: Any):
            self.calls.append(kwargs)
            reply = self._replies[len(self.calls) - 1] if len(self.calls) <= len(self._replies) else "OK"

            async def _gen():
                yield SimpleNamespace(
                    candidates=[
                        SimpleNamespace(
                            finish_reason="STOP",
                            content=SimpleNamespace(
                                parts=[SimpleNamespace(thought=False, text=reply)]
                            ),
                        )
                    ]
                )

            return _gen()

        self.aio = SimpleNamespace(
            models=SimpleNamespace(generate_content_stream=_generate_content_stream)
        )


def test_multilingual_detection_covers_scripts_code_switching_and_transliteration() -> None:
    """Tests cases 1-8 and 10: scripts, Tanglish, Hinglish, Spanglish, Arabic-English, transliteration, 3-lang mix."""
    # 1. Pure Tamil
    langs, style, _, _ = analyze_message_style("செயற்கை நுண்ணறிவு பற்றி விளக்கவும்.")
    assert "tamil_script" in langs
    assert style == "tamil_script"

    # 2. Tanglish
    langs, style, cs, translit = analyze_message_style("Enaku machine learning easy ah explain pannu.")
    assert "tamil_translit" in langs and "english" in langs
    assert style == "tanglish"
    assert cs is True and translit is True

    # 3. Tamil-English mixtures (Romanized & mixed script)
    _, style_mix_rom, cs_rom, _ = analyze_message_style("Indha function enna purpose ku use aaguthu?")
    assert style_mix_rom == "tanglish" and cs_rom is True
    _, style_mix_script, cs_script, _ = analyze_message_style("எனக்கு Python கற்றுக்கொடு.")
    assert style_mix_script == "tamil_english" and cs_script is True

    # 4. Hindi-English mixtures
    langs_hi, style_hi, cs_hi, translit_hi = analyze_message_style("Mujhe Python ka code explain karo.")
    assert "hindi_translit" in langs_hi and style_hi == "hinglish"
    assert cs_hi is True and translit_hi is True
    _, style_hi2, cs_hi2, _ = analyze_message_style("Ye error fix kaise karna hai?")
    assert style_hi2 == "hinglish" and cs_hi2 is True
    _, style_hi3, _, _ = analyze_message_style("Mujhe Python ka loop concept short mein explain karo.")
    assert style_hi3 == "hinglish"

    # 5. Spanish-English mixtures
    langs_es, style_es, cs_es, _ = analyze_message_style("Can you ayudarme with my homework?")
    assert "spanish" in langs_es and "english" in langs_es
    assert style_es == "spanglish" and cs_es is True

    # 6. Arabic-English mixtures
    langs_ar, style_ar, cs_ar, _ = analyze_message_style("هذا Python API ما يشتغل، how can I fix it?")
    assert "arabic_script" in langs_ar and "english" in langs_ar
    assert style_ar == "arabic_english" and cs_ar is True

    # 7. Native script vs Latin transliteration recognition (without pre-translation)
    _, style_ta_tr, _, tr_ta = analyze_message_style("Enakku Python kathukodu.")
    _, style_hi_tr, _, tr_hi = analyze_message_style("Mujhe Python sikhao.")
    assert style_ta_tr == "tanglish" and tr_ta is True
    assert style_hi_tr == "hinglish" and tr_hi is True

    # 8. Three-language mixed input
    langs_3, style_3, cs_3, _ = analyze_message_style(
        "Mujhe REST API connect pannu with my backend, gracias!"
    )
    assert style_3 == "mixed_multilingual"
    assert cs_3 is True
    assert {"hindi_translit", "tamil_translit", "spanish", "english"}.issubset(set(langs_3))

    # 10. Taglish technical API/frontend question & search gating
    _, style_tl, cs_tl, _ = analyze_message_style("Paano mag connect ng API to my frontend?")
    assert style_tl == "taglish" and cs_tl is True
    assert should_use_google_search("Enaku machine learning easy ah explain pannu.") is False
    assert should_use_google_search("Mujhe Python ka code explain karo.") is False
    assert should_use_google_search("Vanakkam!") is False
    assert should_use_google_search("Namaste!") is False
    assert should_use_google_search("Inniku gold rate enna?") is True
    assert should_use_google_search("Aaj Bitcoin price kya hai?") is True

    # None of these multilingual text/code questions are misrouted to image generation
    for text_prompt in (
        "Enaku machine learning easy ah explain pannu.",
        "Mujhe Python ka code explain karo.",
        "Can you ayudarme with my homework?",
        "Paano mag connect ng API to my frontend?",
        "Indha function enna purpose ku use aaguthu?",
        "Ye error fix kaise karna hai?",
        "எனக்கு Python கற்றுக்கொடு.",
    ):
        assert is_image_generation_request(text_prompt) is False


def test_language_preference_and_multilingual_followup_continuity() -> None:
    """Distinguishes explicit output language preference from input message and preserves continuity."""
    assert detect_explicit_language_preference("Explain Python decorators in Tamil") == "Tamil"
    assert detect_explicit_language_preference("Idhe concept Hindi mein samjhao") == "Hindi"
    assert detect_explicit_language_preference("Pure English la answer pannu") == "English"

    assert is_contextual_followup("Idhe Tamil la sollu", "Decorators wrap functions cleanly.") is True
    assert is_contextual_followup("Iska example dikhao", "Decorators wrap functions cleanly.") is True
    assert is_contextual_followup("Explícame eso más fácil", "Decorators wrap functions cleanly.") is True
    assert is_contextual_followup("Vanakkam!") is False

    profile = analyze_multilingual_turn(
        "Ippo Hindi mein example batao",
        [
            {"role": "user", "content": "Enaku Python decorators explain pannu."},
            {"role": "assistant", "content": "Decorators oru function behavior ah wrap panni extend pannum."},
            {"role": "user", "content": "Ippo Hindi mein example batao"},
        ],
    )
    assert profile.previous_style == "tanglish"
    assert profile.switched_language is True
    assert profile.preferred_response_language == "Hindi"
    guidance = profile.to_system_guidance()
    assert "Do NOT reset conversation memory" in guidance
    assert "respond in Hindi" in guidance


@pytest.mark.asyncio
async def test_mid_conversation_language_switching_and_original_text_preservation(make_test_app) -> None:
    """Test case 9 & 10: Switching Tanglish -> Hinglish/Hindi -> English keeps full context and raw prompts."""
    fake_gemini = CapturingGeminiClient(
        [
            "Decorator na oru function ku wrapper maadhiri work aagum, original code touch pannama features add pannalam.",
            "Haan, Python mein decorator `@wrapper` use karke kisi function ko wrap karta hai bina original logic badle.",
            "In summary, decorators wrap functions cleanly to add reusable cross-cutting logic.",
        ]
    )

    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite,gemini-3.5-flash",
        llm_api_key="AQ.test-key",
        feature_web_search=False,
    )
    app.state.genai_client_factory = lambda _k, _t: fake_gemini
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Turn 1: Tanglish technical question
        r1 = await api.post(
            "/api/chat/stream",
            json={"content": "Enaku Python decorators easy ah explain pannu."},
            headers=headers,
        )
        assert r1.status_code == 200
        meta1 = next(
            json.loads(line[5:].strip())
            for block in r1.text.split("\n\n")
            if "event: meta" in block
            for line in block.splitlines()
            if line.startswith("data:")
        )
        conv_id = meta1["conversation"]["id"]

        # Original Tanglish prompt sent verbatim (NO forced pre-translation into English)
        turn1_call = fake_gemini.calls[0]
        assert turn1_call["contents"][-1].parts[0].text == "Enaku Python decorators easy ah explain pannu."
        assert "tanglish" in turn1_call["config"].system_instruction.lower()

        # Turn 2: Switch language mid-conversation to Hinglish/Hindi while continuing same topic
        r2 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "Idhe concept ippo Hindi mein batao."},
            headers=headers,
        )
        assert r2.status_code == 200

        turn2_call = fake_gemini.calls[1]
        turn2_texts = [c.parts[0].text for c in turn2_call["contents"]]
        # All earlier turns preserved cleanly across the language switch
        assert turn2_texts == [
            "Enaku Python decorators easy ah explain pannu.",
            "Decorator na oru function ku wrapper maadhiri work aagum, original code touch pannama features add pannalam.",
            "Idhe concept ippo Hindi mein batao.",
        ]
        turn2_sys = turn2_call["config"].system_instruction
        assert "switched style" in turn2_sys
        assert "respond in Hindi" in turn2_sys

        # Turn 3: Switch back to pure English follow-up
        r3 = await api.post(
            "/api/chat/stream",
            json={"conversation_id": conv_id, "content": "Now summarize that in English."},
            headers=headers,
        )
        assert r3.status_code == 200
        turn3_texts = [c.parts[0].text for c in fake_gemini.calls[2]["contents"]]
        assert len(turn3_texts) == 5
        assert turn3_texts[-1] == "Now summarize that in English."

    await client.aclose()


def test_short_tanglish_vs_english_false_positives_explicit_targets_and_search_gating() -> None:
    """Short Tanglish hits cleanly while English phrases like La Liga / Da Vinci / AMA do not false-positive."""
    # Positive short Tanglish phrases & contextual particle pairs
    for tanglish_phrase in (
        "Nalla irukka?",
        "Adhu enna?",
        "Seri, enna aachu?",
        "Nandri!",
        "Error varuthu",
        "Python loop easy la sollu",
        "Backend la bug iruku",
        "Ippo Python loop sollu",
    ):
        langs, style, cs, translit = analyze_message_style(tanglish_phrase)
        assert style == "tanglish", f"Expected tanglish for {tanglish_phrase!r}, got {style!r}"
        assert "tamil_translit" in langs
        assert cs is True
        assert translit is True

    # Ordinary English false-positive traps must stay 'english'
    for english_phrase in (
        "La Liga standings",
        "Who painted the Da Vinci Mona Lisa?",
        "Host an AMA on Reddit",
        "Ah ok got it",
    ):
        langs, style, cs, translit = analyze_message_style(english_phrase)
        assert style == "english", f"False-positive style {style!r} for {english_phrase!r}"
        assert langs == ("english",)
        assert cs is False
        assert translit is False

    # Explicit target patterns including hyphenated/mixed forms
    assert detect_explicit_language_preference("Explain closures in Tamil-la") == "Tamil"
    assert detect_explicit_language_preference("Please speak in Tamil") == "Tamil"
    assert detect_explicit_language_preference("Answer in Tamil English mix la") == "Tanglish"
    assert detect_explicit_language_preference("Tanglish-la explain pannu") == "Tanglish"

    # Search gating: coding/non-realtime prompts using ippo/abhi or Tamil-script verbs stay False even after search turn
    for non_realtime in (
        "Ippo Python loop sollu",
        "Abhi Python function batao",
        "Python loop சொல்லு",
        "FastAPI route எழுது",
        "React state பண்ணு",
    ):
        assert should_use_google_search(non_realtime, prior_used_search=False) is False
        assert should_use_google_search(non_realtime, prior_used_search=True) is False

    # True real-time Tamil/Tanglish/Hinglish queries still trigger search
    assert should_use_google_search("Ippo gold rate enna?") is True
    assert should_use_google_search("இன்று தங்க விலை என்ன?") is True


def test_normalize_language_code_and_classify_voice_transcript() -> None:
    """ISO-639-1 normalization and STT transcript classification handle Scribe mixed/Latin outputs cleanly."""
    assert normalize_language_code("tam") == "ta"
    assert normalize_language_code("ta-IN") == "ta"
    assert normalize_language_code("Tamil") == "ta"
    assert normalize_language_code("eng") == "en"
    assert normalize_language_code("en-US") == "en"
    assert normalize_language_code("en_IN") == "en"
    assert normalize_language_code("hin") == "hi"
    assert normalize_language_code("tanglish") is None
    assert normalize_language_code("auto") is None
    assert normalize_language_code("") is None
    assert normalize_language_code(None) is None

    # Latin Tanglish transcript mislabeled by STT as low-confidence English
    style_lat, langs_lat = classify_voice_transcript(
        "Back end la fast API solu",
        stt_language_code="eng",
        stt_probability=0.35,
    )
    assert style_lat == "tanglish"
    assert "tamil_translit" in langs_lat

    # Tamil-tagged Latin STT transcript
    style_ta_lat, langs_ta_lat = classify_voice_transcript(
        "Vanakkam epadi iruka",
        stt_language_code="tam",
        stt_probability=0.80,
    )
    assert style_ta_lat == "tanglish"
    assert "tamil_translit" in langs_ta_lat

    # Mixed Tamil script + English technical terms from scribe_v2
    style_mix, langs_mix = classify_voice_transcript(
        "இந்த React component ரொம்ப நேரம் rerender ஆகுது",
        stt_language_code="tam",
        stt_probability=0.99,
    )
    assert style_mix == "tamil_english"
    assert set(langs_mix) >= {"tamil_script", "english"}

    # High-confidence English stays english
    style_en, langs_en = classify_voice_transcript(
        "Explain how FastAPI dependency injection works.",
        stt_language_code="eng",
        stt_probability=0.99,
    )
    assert style_en == "english"
    assert langs_en == ("english",)

    # Voice style guidance helper covers all target styles cleanly
    assert "neutral Indian English" in build_voice_style_guidance("english")
    assert "conversational spoken Tamil" in build_voice_style_guidance("tamil")
    assert "conversational Tanglish" in build_voice_style_guidance("tanglish")
    assert "conversational Hindi" in build_voice_style_guidance("hindi")


@pytest.mark.asyncio
async def test_voice_mode_speaking_styles_and_text_chat_custom_prompt_preservation(make_test_app) -> None:
    """voice_mode=True injects spoken styles with explicit override precedence; voice_mode=False preserves custom text prompts."""
    # Verify resolve_effective_model_config 5-tuple & resolve_effective_voice_config defaults/clamping
    cfg = Settings(_env_file=None)
    profile = {"settings": {"voice_speed": 1.8, "voice_language": "tamil", "voice_auto_detect": False}}
    model_tuple = resolve_effective_model_config(settings=cfg, profile=profile)
    assert len(model_tuple) == 5
    voice_cfg = resolve_effective_voice_config(settings=cfg, profile=profile)
    assert voice_cfg.voice_speed == pytest.approx(1.2)
    assert voice_cfg.voice_language == "tamil"
    assert voice_cfg.voice_auto_detect is False

    # 1. Gemini voice_mode scenarios (Auto EN, Tamil, Tanglish, Hindi, STT Tanglish hint, Override Precedence)
    fake_gemini = CapturingGeminiClient(["Reply 1", "Reply 2", "Reply 3", "Reply 4", "Reply 5", "Reply 6", "Reply 7"])
    app, client = make_test_app(
        llm_provider="gemini",
        llm_base_url="https://generativelanguage.googleapis.com/v1beta/openai",
        llm_default_model="gemini-3.5-flash-lite",
        llm_available_models="gemini-3.5-flash-lite",
        llm_api_key="AQ.test-key",
        feature_web_search=False,
    )
    app.state.genai_client_factory = lambda _k, _t: fake_gemini
    headers = {"Authorization": f"Bearer {make_jwt(USER_A_ID)}"}

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api:
        # Case A: voice_mode=False normal text chat -> NO Voice Mode Spoken Delivery Guidance
        r_text = await api.post(
            "/api/chat/stream",
            json={"content": "Explain Python generators cleanly.", "voice_mode": False},
            headers=headers,
        )
        assert r_text.status_code == 200
        assert "Voice Mode Spoken Delivery Guidance" not in fake_gemini.calls[0]["config"].system_instruction

        # Case B: voice_mode=True + Auto + English -> Neutral Indian English speaking style
        r_en = await api.post(
            "/api/chat/stream",
            json={
                "content": "Explain Python generators cleanly.",
                "voice_mode": True,
                "voice_language": "auto",
                "stt_language_code": "eng",
                "stt_language_probability": 0.98,
            },
            headers=headers,
        )
        assert r_en.status_code == 200
        sys_en = fake_gemini.calls[1]["config"].system_instruction
        assert "Voice Mode Spoken Delivery Guidance" in sys_en
        assert "neutral Indian English" in sys_en

        # Case C: voice_mode=True + voice_language="tamil" -> conversational spoken Tamil
        r_ta = await api.post(
            "/api/chat/stream",
            json={"content": "Explain Python lists.", "voice_mode": True, "voice_language": "tamil"},
            headers=headers,
        )
        assert r_ta.status_code == 200
        sys_ta = fake_gemini.calls[2]["config"].system_instruction
        assert "conversational spoken Tamil" in sys_ta

        # Case D: voice_mode=True + voice_language="tanglish" -> conversational Tanglish
        r_tg = await api.post(
            "/api/chat/stream",
            json={"content": "Explain Python lists.", "voice_mode": True, "voice_language": "tanglish"},
            headers=headers,
        )
        assert r_tg.status_code == 200
        sys_tg = fake_gemini.calls[3]["config"].system_instruction
        assert "conversational Tanglish" in sys_tg

        # Case E: voice_mode=True + Auto + Hindi/Hinglish prompt -> conversational Hindi
        r_hi = await api.post(
            "/api/chat/stream",
            json={"content": "Mujhe Python decorators samjhao.", "voice_mode": True, "voice_language": "auto"},
            headers=headers,
        )
        assert r_hi.status_code == 200
        sys_hi = fake_gemini.calls[4]["config"].system_instruction
        assert "conversational Hindi" in sys_hi

        # Case F: voice_mode=True + Auto + low-confidence STT Tanglish hint -> Tanglish style
        r_stt = await api.post(
            "/api/chat/stream",
            json={
                "content": "Back end la fast API solu",
                "voice_mode": True,
                "voice_language": "auto",
                "stt_language_code": "eng",
                "stt_language_probability": 0.35,
            },
            headers=headers,
        )
        assert r_stt.status_code == 200
        sys_stt = fake_gemini.calls[5]["config"].system_instruction
        assert "conversational Tanglish" in sys_stt

        # Case G: Explicit in-prompt language target overrides saved/request voice_language="english"
        await api.patch("/api/settings", json={"voice_language": "english"}, headers=headers)
        r_override = await api.post(
            "/api/chat/stream",
            json={
                "content": "Explain async await in Tamil English mix la",
                "voice_mode": True,
                "voice_language": "english",
            },
            headers=headers,
        )
        assert r_override.status_code == 200
        sys_override = fake_gemini.calls[6]["config"].system_instruction
        assert "conversational Tanglish" in sys_override
        assert "even if the user prompt used another language" in sys_override

    await client.aclose()

    # 2. Non-Gemini provider with custom system_prompt & voice_mode=False remains 100% untouched
    captured_openai: list[dict[str, Any]] = []

    def openai_handler(request: httpx.Request) -> httpx.Response:
        captured_openai.append(json.loads(request.content.decode("utf-8")))
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=b'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        )

    app_oa, client_oa = make_test_app(llm_handler=openai_handler)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_oa), base_url="http://test") as api:
        await api.patch(
            "/api/settings",
            json={"system_prompt": "Strict custom text prompt.", "voice_language": "tamil"},
            headers=headers,
        )
        res_oa = await api.post(
            "/api/chat/stream",
            json={"content": "Summarize REST APIs."},
            headers=headers,
        )
        assert res_oa.status_code == 200
        assert captured_openai[0]["messages"][0] == {
            "role": "system",
            "content": "Strict custom text prompt.",
        }
    await client_oa.aclose()
