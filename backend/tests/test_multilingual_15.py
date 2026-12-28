from __future__ import annotations

import pytest

from app.schemas.voice import SUPPORTED_VOICE_LANGUAGES, VoiceSynthesizeRequest
from app.services.multilingual_service import (
    MULTILINGUAL_CORE_SYSTEM_INSTRUCTIONS,
    MULTILINGUAL_GREETING_PATTERN,
    analyze_message_style,
    analyze_multilingual_turn,
    build_voice_style_guidance,
    detect_explicit_language_preference,
    normalize_language_code,
)
from app.services.voice_service import (
    PREVIEW_SAMPLE_PHRASES,
    _STT_LANG_NAMES,
    _resolve_tts_language_code,
)

ALL_15_VOICE_LANGUAGES = (
    "auto",
    "english",
    "tamil",
    "tanglish",
    "hindi",
    "telugu",
    "malayalam",
    "kannada",
    "bengali",
    "marathi",
    "gujarati",
    "punjabi",
    "odia",
    "assamese",
    "urdu",
)


@pytest.mark.parametrize(
    ("text", "expected_signal", "expected_style"),
    [
        ("Explain how async await works in Python.", "english", "english"),
        ("பைதான் மொழியில் சுழற்சிகளை விளக்கவும்.", "tamil_script", "tamil_script"),
        ("Enaku FastAPI routing easy ah explain pannu.", "tamil_translit", "tanglish"),
        ("पायथन में डेकोरेटर क्या होते हैं?", "hindi_script", "hindi_script"),
        ("Mujhe REST API simple mein samjhao.", "hindi_translit", "hinglish"),
        ("పైథాన్‌లో లూప్స్ ఎలా పనిచేస్తాయి?", "telugu_script", "telugu_script"),
        ("പൈത്തണിൽ ഫംഗ്ഷൻ എങ്ങനെ എഴുതാം?", "malayalam_script", "malayalam_script"),
        ("ಪೈಥಾನ್‌ನಲ್ಲಿ ಲೂಪ್ ಹೇಗೆ ಕೆಲಸ ಮಾಡುತ್ತದೆ?", "kannada_script", "kannada_script"),
        ("পাইথনে লুপ কীভাবে কাজ করে?", "bengali_script", "bengali_script"),
        ("मला पायथनमध्ये लूप कसे काम करतात ते सांगा.", "marathi_script", "marathi_script"),
        ("પાયથનમાં લૂપ કેવી રીતે કામ કરે છે?", "gujarati_script", "gujarati_script"),
        ("ਪਾਈਥਨ ਵਿੱਚ ਲੂਪ ਕਿਵੇਂ ਕੰਮ ਕਰਦੇ ਹਨ?", "punjabi_script", "punjabi_script"),
        ("ପାଇଥନରେ ଲୁପ୍ କିପରି କାମ କରେ?", "odia_script", "odia_script"),
        ("পাইথনত লুপ কেনেকৈ কাম কৰে বুজাওক।", "assamese_script", "assamese_script"),
        ("پائتھن میں لوپ کیسے کام کرتا ہے؟", "urdu_script", "urdu_script"),
    ],
)
def test_all_15_languages_native_and_mixed_script_detection(
    text: str,
    expected_signal: str,
    expected_style: str,
) -> None:
    signals, style, _, _ = analyze_message_style(text)
    assert expected_signal in signals, f"Expected {expected_signal!r} in {signals!r} for {text!r}"
    assert style == expected_style, f"Expected {expected_style!r}, got {style!r} for {text!r}"


@pytest.mark.parametrize(
    ("text", "expected_signal"),
    [
        ("Naaku Python loop Telugu lo cheppandi.", "telugu_translit"),
        ("Enikku async await Malayalam il parayu.", "malayalam_translit"),
        ("Nanage REST API Kannada dalli heli.", "kannada_translit"),
        ("Amar Python bug ta bujhiye bolun.", "bengali_translit"),
        ("Mala FastAPI Marathi madhe sanga.", "marathi_translit"),
        ("Python loop Gujarati ma samjavo.", "gujarati_translit"),
        ("Mainu Python loop Punjabi vich dasso.", "punjabi_translit"),
        ("Mote kuha Python loop Odia re kemiti.", "odia_translit"),
        ("Apuni Python loop Assamese ot bujai diya.", "assamese_translit"),
        ("Assalamu alaikum, Urdu mein batayein.", "urdu_translit"),
    ],
)
def test_transliterated_cues_for_all_added_languages(text: str, expected_signal: str) -> None:
    signals, _, _, is_translit = analyze_message_style(text)
    assert expected_signal in signals, f"Expected {expected_signal!r} in {signals!r} for {text!r}"
    assert is_translit is True


def test_mixed_script_code_switching_for_new_scripts() -> None:
    signals_mr, style_mr, cs_mr, _ = analyze_message_style("मला Python API समजावून सांगा.")
    assert "marathi_script" in signals_mr and "english" in signals_mr
    assert style_mr == "marathi_english" and cs_mr is True

    signals_as, style_as, cs_as, _ = analyze_message_style("মোক Python API বুজাওক।")
    assert "assamese_script" in signals_as and "english" in signals_as
    assert style_as == "assamese_english" and cs_as is True

    signals_ur, style_ur, cs_ur, _ = analyze_message_style("مجھے Python API سمجھا دیں۔")
    assert "urdu_script" in signals_ur and "english" in signals_ur
    assert style_ur == "urdu_english" and cs_ur is True

    # Ensure standard Arabic script still stays arabic_english, NOT urdu_english
    signals_ar, style_ar, cs_ar, _ = analyze_message_style("هذا Python API ما يشتغل، how can I fix it?")
    assert "arabic_script" in signals_ar and "urdu_script" not in signals_ar
    assert style_ar == "arabic_english" and cs_ar is True


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("en", "en"),
        ("eng", "en"),
        ("en-IN", "en"),
        ("ta", "ta"),
        ("tam", "ta"),
        ("ta-IN", "ta"),
        ("tanglish", None),
        ("hi", "hi"),
        ("hin", "hi"),
        ("hinglish", None),
        ("te", "te"),
        ("tel", "te"),
        ("telugu", "te"),
        ("ml", "ml"),
        ("mal", "ml"),
        ("malayalam", "ml"),
        ("kn", "kn"),
        ("kan", "kn"),
        ("kannada", "kn"),
        ("bn", "bn"),
        ("ben", "bn"),
        ("bangla", "bn"),
        ("mr", "mr"),
        ("mar", "mr"),
        ("marathi", "mr"),
        ("gu", "gu"),
        ("guj", "gu"),
        ("gujarati", "gu"),
        ("pa", "pa"),
        ("pan", "pa"),
        ("punjabi", "pa"),
        ("or", "or"),
        ("ori", "or"),
        ("ory", "or"),
        ("odia", "or"),
        ("oriya", "or"),
        ("as", "as"),
        ("asm", "as"),
        ("assamese", "as"),
        ("ur", "ur"),
        ("urd", "ur"),
        ("urdu", "ur"),
    ],
)
def test_iso_aliases_for_all_15_languages(raw: str, expected: str | None) -> None:
    assert normalize_language_code(raw) == expected


@pytest.mark.parametrize(
    ("prompt", "expected_lang"),
    [
        ("Explain closures in Marathi", "Marathi"),
        ("Marathi madhe explain kara", "Marathi"),
        ("Explain closures in Gujarati", "Gujarati"),
        ("Gujarati ma samjavo", "Gujarati"),
        ("Explain closures in Punjabi", "Punjabi"),
        ("Punjabi vich dasso", "Punjabi"),
        ("Explain closures in Odia", "Odia"),
        ("Odia re bujhau", "Odia"),
        ("Explain closures in Assamese", "Assamese"),
        ("Assamese ot bujai diya", "Assamese"),
        ("Explain closures in Urdu", "Urdu"),
        ("Urdu mein batayein", "Urdu"),
        ("Explain closures in Telugu", "Telugu"),
        ("Explain closures in Malayalam", "Malayalam"),
        ("Explain closures in Kannada", "Kannada"),
        ("Explain closures in Bangla", "Bengali"),
    ],
)
def test_explicit_target_language_preferences_all_15(prompt: str, expected_lang: str) -> None:
    assert detect_explicit_language_preference(prompt) == expected_lang


def test_greetings_guidance_and_voice_schema_service_coverage() -> None:
    for greeting in (
        "Namaskaram!",
        "Dhanyavadagalu",
        "Nomoshkar!",
        "Kem chho?",
        "Sat sri akal!",
        "Nomoskar",
        "Assalamu alaikum",
        "నమస్కారం",
        "നമസ്കാരം",
        "ನಮಸ್ಕಾರ",
        "নমস্কাৰ",
        "السلام علیکم",
    ):
        assert MULTILINGUAL_GREETING_PATTERN.match(greeting), f"Greeting missed: {greeting!r}"

    # All 15 languages listed in core instructions
    for lang in ("English", "Tamil", "Tanglish", "Hindi", "Hinglish", "Telugu", "Malayalam", "Kannada", "Bengali", "Marathi", "Gujarati", "Punjabi", "Odia", "Assamese", "Urdu"):
        assert lang in MULTILINGUAL_CORE_SYSTEM_INSTRUCTIONS

    # Voice schema compatibility & expansion
    assert SUPPORTED_VOICE_LANGUAGES == ALL_15_VOICE_LANGUAGES
    for lang in ALL_15_VOICE_LANGUAGES:
        req = VoiceSynthesizeRequest(text="Hello", voice_language=lang)  # type: ignore[arg-type]
        assert req.voice_language == lang
        assert lang in PREVIEW_SAMPLE_PHRASES
        if lang not in {"auto", "tanglish"}:
            resolved = _resolve_tts_language_code(language_code=None, voice_language=lang)
            assert resolved is not None and len(resolved) == 2
        else:
            assert _resolve_tts_language_code(language_code=None, voice_language=lang) is None

    # STT display names & spoken guidance cover every language
    for iso in ("en", "ta", "hi", "te", "ml", "kn", "bn", "mr", "gu", "pa", "or", "as", "ur"):
        assert iso in _STT_LANG_NAMES
        guidance = build_voice_style_guidance(_STT_LANG_NAMES[iso].lower())
        assert "Voice Mode Spoken Delivery Guidance:" in guidance

    # Turn switching preserves prior context guidance
    turn = analyze_multilingual_turn("Now explain in Urdu mein")
    assert turn.preferred_response_language == "Urdu"
    assert "respond in Urdu" in turn.to_system_guidance()


def test_transliteration_does_not_false_positive_on_english_lookalikes() -> None:
    for english_sentence in (
        "Open the settings menu and check the theme.",
        "The horse has a dark mane.",
        "A castle surrounded by a deep mote.",
        "Check if the file uses Kotlin syntax.",
    ):
        signals, style, is_cs, is_translit = analyze_message_style(english_sentence)
        assert style == "english", f"False positive {style!r} for {english_sentence!r}"
        assert signals == ("english",)
        assert is_cs is False
        assert is_translit is False
