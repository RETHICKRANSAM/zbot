from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app.services.image_service import is_image_generation_request
from app.services.llm_service import is_contextual_followup, should_use_google_search
from app.services.multilingual_service import (
    analyze_message_style,
    analyze_multilingual_turn,
    detect_explicit_language_preference,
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
