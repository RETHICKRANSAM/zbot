from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

# Unicode script detectors for exact non-Latin script recognition
_SCRIPT_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("tamil_script", re.compile(r"[\u0B80-\u0BFF]")),
    ("hindi_script", re.compile(r"[\u0900-\u097F]")),
    ("telugu_script", re.compile(r"[\u0C00-\u0C7F]")),
    ("malayalam_script", re.compile(r"[\u0D00-\u0D7F]")),
    ("kannada_script", re.compile(r"[\u0C80-\u0CFF]")),
    ("bengali_script", re.compile(r"[\u0980-\u09FF]")),
    ("arabic_script", re.compile(r"[\u0600-\u06FF]")),
    ("japanese_script", re.compile(r"[\u3040-\u30FF]")),
    ("korean_script", re.compile(r"[\uAC00-\uD7AF\u1100-\u11FF]")),
    ("chinese_script", re.compile(r"[\u4E00-\u9FFF]")),
)

# Core distinctive Tanglish lexicon and contextual particle pairs (avoids bare la/da/pa/ah/ama false positives)
_TANGLISH_STRONG_PATTERN = re.compile(
    r"\b(?:"
    r"enaku|enakku|pannu|pannunga|pannalam|pandra|panra|panren|pandren|"
    r"sollu|sollunga|epdi|eppadi|indha|intha|andha|entha|"
    r"enna|edhu|ethu|athu|adhu|adhe|aaguthu|aagudhu|aagala|aachu|aagum|"
    r"iruku|irukku|iruken|irukken|irukeenga|irukka|illai|illa|"
    r"venum|venuma|vendam|puriyala|puriyudhu|pathi|pathu|"
    r"kathukodu|kathuko|ezhudhu|kudu|kudunga|vanakkam|nanri|nandri|"
    r"romba|konjam|inniku|naalaiku|ippo|apram|avaroda|idhu|idhe|"
    r"theriyala|theriyum|theriyadhu|theriyathu|nalla|seri|paaru|varuthu|mudiyala|"
    r"aama|enga|yaaru|yaru|eppo|podu|vaanga|ponga|"
    r"(?:tamil|tanglish|english|python|java|javascript|typescript|react|fastapi|"
    r"backend|back\s+end|frontend|front\s+end|api|database|sql|code|error|bug|"
    r"voice|speech|audio|text|file|line|loop|function|class|"
    r"simple|easy|short|clear|fast|slow|step|detail|details|brief|example)"
    r"(?:\s+|-)+(?:la|ku|kku|oda|ah)"
    r")\b",
    re.IGNORECASE,
)

# Secondary phonetic spellings emitted by STT (checked only when STT metadata hints Tamil or low-confidence EN)
_TANGLISH_STT_RELAXED_PATTERN = re.compile(
    r"\b(?:panu|panunga|solu|solunga|kudhu|achu|kitta|iruka|epadi)\b",
    re.IGNORECASE,
)

_HINGLISH_STRONG_PATTERN = re.compile(
    r"\b("
    r"mujhe|mujhko|karo|karna|karein|batao|bataiye|samjhao|samjha|sikhao|sikhana|"
    r"kaise|kaisa|kaisi|kyu|kyun|kyunki|mera|meri|mere|hum|aap|tum|yeh|ye\s+(?:error|code|kya|kaise)|"
    r"hai|hain|mein|namaste|dhanyawad|shukriya|aaj|abhi|theek|thik|nahi|haan|bahut|acha|achha|"
    r"kitna|kahan|dikhao|iska|unka|usko|isse|chahiye|chahie|wala|wali|wale|seekhna|"
    r"hindi\s+mein|hinglish"
    r")\b",
    re.IGNORECASE,
)

_SPANISH_PATTERN = re.compile(
    r"(?:[áéíóúñü¿¡]|"
    r"\b(ayudarme|ayuda|puedes|por\s+favor|gracias|hola|como\s+esta|cómo|hacer|explica|"
    r"explícame|necesito|quiero|tengo|porque|pero|también|español|espanol|archivo|tarea|"
    r"para\s+mi|con\s+mi|que\s+es|cómo\s+funciona)\b)",
    re.IGNORECASE,
)

_TAGLISH_PATTERN = re.compile(
    r"\b("
    r"paano|pwede|puwede|salamat|bakit|saan|sino|ano\s+ang|para\s+sa|ito|yung|iyan|"
    r"kailangan|gawin|tulong|mag[-\s]?\w+|naman|talaga|paki|"
    r"connect\s+ng|ng\s+api"
    r")\b",
    re.IGNORECASE,
)

_FRENCH_PATTERN = re.compile(
    r"(?:[àâçèéêëîïôùûüÿœæ]|"
    r"\b(bonjour|salut|merci|comment|pourquoi|avec|pour|pouvez[-\s]vous|explique|expliquez|"
    r"j'ai|c'est|est[-\s]ce|français|francais|aide[-\s]moi|besoin)\b)",
    re.IGNORECASE,
)

_GERMAN_PATTERN = re.compile(
    r"(?:[äöüß]|"
    r"\b(hallo|danke|bitte|warum|wie\s+geht|kannst\s+du|erkläre|erklären|nicht|"
    r"hilfe|mein\s+(?:name|problem|haus|code|freund)|ich\s+(?:bin|habe)|das\s+ist|deutsch)\b)",
    re.IGNORECASE,
)

_PORTUGUESE_PATTERN = re.compile(
    r"(?:[ãõçáéíóú]|"
    r"\b(olá|ola|obrigado|obrigada|você|voce|como\s+fazer|posso|pode\s+me|ajudar|"
    r"preciso|explica|português|portugues|não|então)\b)",
    re.IGNORECASE,
)

_ARABIC_ROMANIZED_PATTERN = re.compile(
    r"\b(marhaba|shukran|yalla|habibi|inshallah|kifak|kayf|shu|leish|aywa|mumkin|biddi|ana)\b",
    re.IGNORECASE,
)

_ENGLISH_LEXICAL_PATTERN = re.compile(
    r"\b("
    r"the|is|are|was|were|what|how|why|when|where|which|who|explain|write|create|help|with|my|"
    r"your|for|and|this|that|can|you|could|would|please|fix|error|purpose|function|code|"
    r"machine|learning|connect|frontend|backend|api|database|homework|program|easy|simple"
    r")\b",
    re.IGNORECASE,
)

# Explicit target response language override patterns (mixed styles checked before pure languages)
_TARGET_VERB_PREFIX = r"(?:in|reply\s+in|respond\s+in|answer\s+in|speak\s+in|talk\s+in|translate\s+to)"
_EXPLICIT_TARGET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "Tanglish",
        re.compile(
            rf"\b(?:{_TARGET_VERB_PREFIX}\s+tanglish|tanglish(?:\s+|-)+la|"
            r"tamil[\s-]+(?:and\s+)?english(?:\s+mix)?(?:\s+(?:la|only))?|"
            r"english[\s-]+(?:and\s+)?tamil(?:\s+mix)?(?:\s+(?:la|only))?)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Hinglish",
        re.compile(
            rf"\b(?:{_TARGET_VERB_PREFIX}\s+hinglish|hinglish(?:\s+|-)+mein|"
            r"hindi[\s-]+(?:and\s+)?english(?:\s+mix)?(?:\s+(?:mein|only))?|"
            r"english[\s-]+(?:and\s+)?hindi(?:\s+mix)?(?:\s+(?:mein|only))?)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "Tamil",
        re.compile(
            rf"\b{_TARGET_VERB_PREFIX}\s+tamil\b|\btamil(?:\s+|-)+la\b|தமிழில்",
            re.IGNORECASE,
        ),
    ),
    (
        "Hindi",
        re.compile(
            rf"\b{_TARGET_VERB_PREFIX}\s+hindi\b|\bhindi(?:\s+|-)+mein\b|हिंदी\s+में",
            re.IGNORECASE,
        ),
    ),
    (
        "English",
        re.compile(
            rf"\b{_TARGET_VERB_PREFIX}\s+english\b|\benglish(?:\s+|-)+(?:la|mein|only)\b",
            re.IGNORECASE,
        ),
    ),
    ("Telugu", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+telugu\b|తెలుగులో", re.IGNORECASE)),
    ("Malayalam", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+malayalam\b|മലയാളത്തിൽ", re.IGNORECASE)),
    ("Kannada", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+kannada\b|ಕನ್ನಡದಲ್ಲಿ", re.IGNORECASE)),
    ("Bengali", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+(?:bengali|bangla)\b|বাংলায়", re.IGNORECASE)),
    ("Spanish", re.compile(rf"\b(?:{_TARGET_VERB_PREFIX}|en)\s+(?:spanish|español|espanol)\b", re.IGNORECASE)),
    ("French", re.compile(rf"\b(?:{_TARGET_VERB_PREFIX}|en)\s+(?:french|français|francais)\b", re.IGNORECASE)),
    ("German", re.compile(rf"\b(?:{_TARGET_VERB_PREFIX}|auf)\s+(?:german|deutsch)\b", re.IGNORECASE)),
    ("Arabic", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+arabic\b|بالعربية", re.IGNORECASE)),
    ("Portuguese", re.compile(rf"\b(?:{_TARGET_VERB_PREFIX}|em)\s+(?:portuguese|português|portugues)\b", re.IGNORECASE)),
    ("Japanese", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+japanese\b|日本語で", re.IGNORECASE)),
    ("Korean", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+korean\b|한국어로", re.IGNORECASE)),
    ("Chinese", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+(?:chinese|mandarin)\b|用中文", re.IGNORECASE)),
)

# Multilingual conversational follow-up / continuation markers across scripts & romanizations
MULTILINGUAL_FOLLOWUP_PATTERN = re.compile(
    r"(?:"
    r"\b(?:idhu|idhe|athu|adhu|adhe|apram|innoru|melum|en\s+code|idha|adhoda|avar|avanga|avaru|avaroda|"
    r"iska|iski|iske|isko|isme|uske|uska|uski|unko|unka|phir|aur\s+detail|samjhao|batao\s+aur|"
    r"eso|esto|esta|este|sobre\s+eso|más\s+detalles|mas\s+detalles|por\s+qué|como\s+asi|"
    r"cela|ça|celui|plus\s+de\s+détails|das|dazu|warum|mehr\s+details|isso|isto|sobre\s+isso)\b"
    r"|இது|இதை|அது|அதை|மேலும்|எப்படி|அவர்"
    r"|यह|ये|वह|वो|इस|उस|इसका|उसका|और\s+बताओ|कैसे"
    r"|هذا|هذه|ذلك|كيف|لماذا|أخبرني\s+المزيد|بالتفصيل"
    r"|これ|それ|あれ|もっと詳しく|なぜ"
    r"|이것|그것|더\s+자세히|왜"
    r"|这个|那个|为什么|详细说说"
    r")",
    re.IGNORECASE,
)

# Multilingual greetings & smalltalk (so pure greetings skip web search cleanly)
MULTILINGUAL_GREETING_PATTERN = re.compile(
    r"^\s*(?:"
    r"vanakkam|nandri|nanri|eppadi\s+irukeenga|eppadi\s+iruka|"
    r"namaste|namaskar|kaise\s+ho|kaise\s+hain|kya\s+haal\s+hai|shukriya|dhanyawad|"
    r"hola|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|gracias|qu[eé]\s+tal|"
    r"bonjour|salut|bonsoir|merci|comment\s+[çc]a\s+va|"
    r"hallo|guten\s+tag|guten\s+morgen|danke|wie\s+geht'?s|"
    r"ol[aá]|bom\s+dia|obrigado|obrigada|tudo\s+bem|"
    r"kamusta|kumusta|salamat|mabuhay|"
    r"marhaba|ahlan|salam|shukran|"
    r"வணக்கம்|நன்றி|எப்படி\s+இருக்கீங்க|"
    r"नमस्ते|नमस्कार|धन्यवाद|कैसे\s+हो|"
    r"مرحبا|أهلا|شكرا|السلام\s+عليكم|"
    r"こんにちは|こんばんは|ありがとう|おはよう|"
    r"안녕하세요|감사합니다|"
    r"你好|谢谢|早上好"
    r")\s*[!?.।؟]*\s*$",
    re.IGNORECASE,
)

# Multilingual real-time news/price/score intent markers (avoids bare ippo/abhi false positives on coding prompts)
MULTILINGUAL_REALTIME_PATTERN = re.compile(
    r"(?:"
    r"\b(?:inniku|indru|aaj|taza|taaza|khabar|samachar|bhav|daam|keemat|score\s+(?:kya|enna)|rate\s+(?:enna|kya)|"
    r"(?:ippo|abhi)\s+(?:enna\s+|kya\s+)?(?:news|weather|mausam|score|rate|price|khabar|samachar|bhav|daam|keemat|match|winner|gold|bitcoin)|"
    r"(?:rate|score|price|news|weather|mausam|bhav|daam|keemat)\s+(?:ippo|abhi)|"
    r"hoy|ahora|noticias|precio|clima|pron[oó]stico|hoy\s+en\s+d[ií]a|"
    r"aujourd'hui|maintenant|actualit[eé]s|prix|m[eé]t[eé]o|"
    r"heute|jetzt|nachrichten|preis|wetter|"
    r"hoje|agora|not[ií]cias|pre[cç]o)\b"
    r"|இன்று|இப்போது|செய்திகள்|விலை|தற்போதைய"
    r"|आज|अभी|ताजा\s+खबर|समाचार|कीमत|भाव|मौसम"
    r"|اليوم|الآن|أخبار|سعر|الطقس"
    r"|今日|最新|ニュース|価格|天気"
    r"|오늘|최신|뉴스|가격|날씨"
    r"|今天|最新|新闻|价格|天气"
    r")",
    re.IGNORECASE,
)

MULTILINGUAL_CORE_SYSTEM_INSTRUCTIONS = (
    "\n\nMultilingual, Transliteration & Code-Switching Intelligence:\n"
    "- Understand and respond naturally across all supported languages (English, Tamil, Hindi, Telugu, Malayalam, "
    "Kannada, Bengali, Spanish, French, German, Arabic, Chinese, Japanese, Korean, Portuguese, Tagalog, and others).\n"
    "- Seamlessly understand both native scripts (e.g., Tamil தமிழ், Devanagari हिन्दी, Arabic العربية, CJK) and Latin-script "
    "transliterations (e.g., 'Enakku Python kathukodu', 'Mujhe Python sikhao').\n"
    "- Seamlessly understand sentence-level code-switching and mixed languages (Tanglish, Hinglish, Spanglish, Taglish, "
    "Tamil-English, Hindi-English, or three-language mixtures) plus regional phrasing and informal grammar—never treat mixed "
    "speech as errors or lecture the user on grammar.\n"
    "- Intelligent Language Matching:\n"
    "  * Match the user's natural language mixture, script, and tone closely unless they ask for a specific language:\n"
    "    - Pure English -> clear English.\n"
    "    - Native script (e.g., pure Tamil / Hindi / Arabic / Spanish) -> respond in that native script.\n"
    "    - Transliterated or code-switched input (e.g., Tanglish -> natural Tanglish; Hinglish -> natural Hinglish; "
    "Spanglish/Taglish -> natural matching blend) -> respond naturally in a matching conversational mixture.\n"
    "  * Distinguish the input message's language from an explicit user request (e.g., if asked in English to 'Explain in Tamil' "
    "or asked in Tanglish 'Pure English la sollu', honor the requested output language).\n"
    "- Never unnecessarily force-translate replies into English or rewrite technical terminology.\n"
    "- Keep standard programming and domain terms intact (API, backend, frontend, machine learning, database, function, bug, "
    "class, variable, CLI commands, and syntax-highlighted code blocks).\n"
    "- Maintain full multi-turn conversation memory when a user switches languages or scripts mid-thread."
)


@dataclass(frozen=True)
class MultilingualTurnProfile:
    """Observed language/script signals for the current user message and thread."""

    detected_languages: tuple[str, ...]
    style_label: str  # e.g., "tanglish", "hinglish", "tamil_script", "mixed_multilingual", "english"
    is_code_switched: bool
    is_transliterated: bool
    preferred_response_language: str | None
    previous_style: str | None
    switched_language: bool

    def to_system_guidance(self) -> str:
        """Build a concise, non-restrictive turn guidance addendum for Gemini."""
        if (
            self.style_label == "english"
            and not self.preferred_response_language
            and not self.switched_language
            and not self.previous_style
        ):
            return MULTILINGUAL_CORE_SYSTEM_INSTRUCTIONS

        parts = [MULTILINGUAL_CORE_SYSTEM_INSTRUCTIONS, "\nTurn Language Context:"]
        parts.append(
            f"- Detected input signals: {', '.join(self.detected_languages)} (style: {self.style_label})."
        )
        if self.is_transliterated:
            parts.append(
                "- The user wrote in Latin-script transliteration/phonetic spelling; interpret phonetically without requesting script conversion."
            )
        if self.is_code_switched:
            parts.append(
                "- The user is code-switching across multiple languages in one turn; respond naturally in a compatible blend while keeping technical terms in English."
            )
        if self.preferred_response_language:
            parts.append(
                f"- Explicit target language preference detected: respond in {self.preferred_response_language} while keeping conversation context intact."
            )
        elif self.style_label == "tanglish":
            parts.append("- Preferred response mirror: natural conversational Tanglish (Tamil-English mix) with English technical terms.")
        elif self.style_label == "tamil_script":
            parts.append("- Preferred response mirror: natural conversational Tamil script (தமிழ்) keeping standard English technical terms intact.")
        elif self.style_label == "tamil_english":
            parts.append("- Preferred response mirror: natural Tamil script blended with English technical terms matching the user's phrasing.")
        elif self.style_label == "hinglish":
            parts.append("- Preferred response mirror: natural conversational Hinglish (Hindi-English mix) with English technical terms.")
        elif self.style_label == "hindi_script":
            parts.append("- Preferred response mirror: natural conversational Hindi (हिन्दी) keeping standard English technical terms intact.")
        elif self.style_label != "english":
            parts.append("- Preferred response mirror: match the dominant language/script and mixture of the user's latest message.")
        if self.switched_language and self.previous_style:
            parts.append(
                f"- Note: The user switched style from {self.previous_style} to {self.style_label}. Do NOT reset conversation memory; continue seamlessly in the current style."
            )
        return "\n".join(parts)


_ISO_LANGUAGE_ALIASES: dict[str, str | None] = {
    "auto": None,
    "tanglish": None,
    "hinglish": None,
    "spanglish": None,
    "taglish": None,
    "ta": "ta",
    "tam": "ta",
    "tamil": "ta",
    "en": "en",
    "eng": "en",
    "english": "en",
    "hi": "hi",
    "hin": "hi",
    "hindi": "hi",
    "te": "te",
    "tel": "te",
    "telugu": "te",
    "ml": "ml",
    "mal": "ml",
    "malayalam": "ml",
    "kn": "kn",
    "kan": "kn",
    "kannada": "kn",
    "bn": "bn",
    "ben": "bn",
    "bengali": "bn",
    "bangla": "bn",
    "es": "es",
    "spa": "es",
    "spanish": "es",
    "fr": "fr",
    "fra": "fr",
    "fre": "fr",
    "french": "fr",
    "de": "de",
    "deu": "de",
    "ger": "de",
    "german": "de",
    "pt": "pt",
    "por": "pt",
    "portuguese": "pt",
    "ar": "ar",
    "ara": "ar",
    "arabic": "ar",
    "ja": "ja",
    "jpn": "ja",
    "japanese": "ja",
    "ko": "ko",
    "kor": "ko",
    "korean": "ko",
    "zh": "zh",
    "zho": "zh",
    "chi": "zh",
    "chinese": "zh",
    "tl": "tl",
    "tgl": "tl",
    "fil": "tl",
    "tagalog": "tl",
    "filipino": "tl",
}


def normalize_language_code(code: str | None) -> str | None:
    """Normalize ISO-639-1/3, BCP-47, and named language values to ISO-639-1 (or None for auto/mixed)."""
    if not isinstance(code, str):
        return None
    cleaned = code.strip().lower().replace("_", "-")
    if not cleaned:
        return None
    if cleaned in _ISO_LANGUAGE_ALIASES:
        return _ISO_LANGUAGE_ALIASES[cleaned]
    if "-" in cleaned:
        base = cleaned.split("-", 1)[0]
        if base in _ISO_LANGUAGE_ALIASES:
            return _ISO_LANGUAGE_ALIASES[base]
    return None


def classify_voice_transcript(
    text: str,
    *,
    stt_language_code: str | None = None,
    stt_probability: float | None = None,
) -> tuple[str, tuple[str, ...]]:
    """Classify an STT transcript into (detected_style, detected_languages) using text and STT hints."""
    cleaned = (text or "").strip()
    if not cleaned:
        return ("english", ("english",))

    signals, style_label, _, _ = analyze_message_style(cleaned)
    signal_list = list(signals)
    stt_lang = normalize_language_code(stt_language_code)
    has_latin = bool(re.search(r"[A-Za-z]", cleaned))

    if style_label == "english" and has_latin:
        relaxed_tanglish_hit = bool(_TANGLISH_STT_RELAXED_PATTERN.search(cleaned))
        if stt_lang == "ta" and "tamil_script" not in signal_list:
            if relaxed_tanglish_hit or stt_probability is None or stt_probability >= 0.55:
                style_label = "tanglish"
                if "tamil_translit" not in signal_list:
                    signal_list.insert(0, "tamil_translit")
        elif stt_lang == "en" and stt_probability is not None and stt_probability < 0.6:
            if relaxed_tanglish_hit or _TANGLISH_STRONG_PATTERN.search(cleaned):
                style_label = "tanglish"
                if "tamil_translit" not in signal_list:
                    signal_list.insert(0, "tamil_translit")
        elif stt_lang == "hi" and "hindi_script" not in signal_list:
            if _HINGLISH_STRONG_PATTERN.search(cleaned) or stt_probability is None or stt_probability >= 0.6:
                style_label = "hinglish"
                if "hindi_translit" not in signal_list:
                    signal_list.insert(0, "hindi_translit")

    return style_label, tuple(dict.fromkeys(signal_list))


def build_voice_style_guidance(target_style: str, *, explicit_override: bool = False) -> str:
    """Build concise spoken-delivery instructions exclusively for active voice_mode turns."""
    normalized = (target_style or "english").strip().lower()
    override_note = (
        " Use this language/style for this spoken reply even if the user prompt used another language."
        if explicit_override
        else ""
    )

    if normalized in {"tamil", "tamil_script", "tamil_english"}:
        style_line = (
            "Respond in natural, conversational spoken Tamil (தமிழ்) rather than overly stiff literary prose, "
            "keeping standard English technical and programming terms (such as Python, API, React, function, loop) intact so speech synthesis pronounces them clearly."
        )
    elif normalized == "tanglish":
        style_line = (
            "Respond in natural conversational Tanglish (a smooth Tamil-English spoken blend in clear phrasing), "
            "keeping English technical and programming terms intact."
        )
    elif normalized in {"hindi", "hindi_script", "hindi_english", "hinglish"}:
        style_line = (
            "Respond in clear, natural conversational Hindi (or natural Hinglish when the user mixes English) "
            "while keeping standard English technical and programming terms intact."
        )
    elif normalized == "english":
        style_line = (
            "Respond in clear, natural neutral Indian English phrasing — warm, crisp, and globally understandable "
            "without exaggerated or forced slang."
        )
    else:
        style_line = (
            f"Respond in clear, natural conversational {normalized} suitable for speech playback, "
            "keeping standard technical terms intact."
        )

    return (
        "\n\nVoice Mode Spoken Delivery Guidance:\n"
        f"- {style_line}{override_note}\n"
        "- Use concise, well-paced sentences suited for natural audio playback; avoid raw Markdown tables, "
        "excessive symbol clutter, or reading long URLs aloud unless explicitly requested."
    )


def detect_explicit_language_preference(prompt: str) -> str | None:
    """Detect whether the user explicitly asked Z to respond in a specific language."""
    cleaned = (prompt or "").strip()
    if not cleaned:
        return None
    for lang_name, pattern in _EXPLICIT_TARGET_PATTERNS:
        if pattern.search(cleaned):
            return lang_name
    return None


def analyze_message_style(text: str) -> tuple[tuple[str, ...], str, bool, bool]:
    """Identify script/mixture signals without calling external pre-translation services."""
    cleaned = (text or "").strip()
    if not cleaned:
        return (("english",), "english", False, False)

    signals: list[str] = []
    scripts_found: list[str] = []

    for script_name, pat in _SCRIPT_PATTERNS:
        if pat.search(cleaned):
            scripts_found.append(script_name)
            signals.append(script_name)

    has_latin = bool(re.search(r"[A-Za-z]", cleaned))
    tanglish_hit = bool(_TANGLISH_STRONG_PATTERN.search(cleaned))
    hinglish_hit = bool(_HINGLISH_STRONG_PATTERN.search(cleaned))
    spanish_hit = bool(_SPANISH_PATTERN.search(cleaned))
    taglish_hit = bool(_TAGLISH_PATTERN.search(cleaned))
    french_hit = bool(_FRENCH_PATTERN.search(cleaned))
    german_hit = bool(_GERMAN_PATTERN.search(cleaned))
    portuguese_hit = bool(_PORTUGUESE_PATTERN.search(cleaned))
    arabic_roman_hit = bool(_ARABIC_ROMANIZED_PATTERN.search(cleaned))
    english_hit = bool(_ENGLISH_LEXICAL_PATTERN.search(cleaned))

    if tanglish_hit:
        signals.append("tamil_translit")
    if hinglish_hit:
        signals.append("hindi_translit")
    if spanish_hit:
        signals.append("spanish")
    if taglish_hit:
        signals.append("tagalog")
    if french_hit:
        signals.append("french")
    if german_hit:
        signals.append("german")
    if portuguese_hit:
        signals.append("portuguese")
    if arabic_roman_hit:
        signals.append("arabic_translit")
    if english_hit and has_latin:
        signals.append("english")

    if not signals and has_latin:
        signals.append("english")

    unique_signals = tuple(dict.fromkeys(signals))
    non_english_signals = [s for s in unique_signals if s != "english"]
    non_english_families = list(
        dict.fromkeys(s.replace("_script", "").replace("_translit", "") for s in non_english_signals)
    )
    is_transliterated = tanglish_hit or hinglish_hit or arabic_roman_hit

    # Count distinct language families present
    has_non_latin = len(scripts_found) > 0
    is_code_switched = (
        len(non_english_families) >= 2
        or (len(non_english_signals) >= 1 and (english_hit or (has_non_latin and has_latin)))
        or tanglish_hit
        or hinglish_hit
        or taglish_hit
    )

    # Determine dominant conversational style label
    if len(non_english_families) >= 2:
        style_label = "mixed_multilingual"
    elif tanglish_hit and ("tamil_script" not in scripts_found):
        style_label = "tanglish"
    elif hinglish_hit and ("hindi_script" not in scripts_found):
        style_label = "hinglish"
    elif taglish_hit:
        style_label = "taglish"
    elif "tamil_script" in scripts_found and has_latin:
        style_label = "tamil_english"
    elif "hindi_script" in scripts_found and has_latin:
        style_label = "hindi_english"
    elif "arabic_script" in scripts_found and has_latin:
        style_label = "arabic_english"
    elif spanish_hit and english_hit:
        style_label = "spanglish"
    elif len(non_english_signals) == 1:
        style_label = non_english_signals[0]
    else:
        style_label = "english"

    if style_label in {"tamil_english", "hindi_english", "arabic_english"} and "english" not in unique_signals:
        unique_signals = (*unique_signals, "english")

    return unique_signals or ("english",), style_label, is_code_switched, is_transliterated


def analyze_multilingual_turn(
    latest_prompt: str,
    history_messages: list[dict[str, Any]] | None = None,
) -> MultilingualTurnProfile:
    """Analyze the latest user turn alongside earlier conversation language styles."""
    detected_langs, style_label, is_code_switched, is_transliterated = analyze_message_style(latest_prompt)
    preferred_lang = detect_explicit_language_preference(latest_prompt)

    previous_style: str | None = None
    if history_messages:
        # Look at prior user turns before the current user prompt
        prior_users = [m for m in history_messages if m.get("role") == "user" and m.get("content")]
        if len(prior_users) >= 2:
            prev_text = str(prior_users[-2]["content"])
            _, previous_style, _, _ = analyze_message_style(prev_text)
        elif len(prior_users) == 1 and str(prior_users[0]["content"]).strip() != (latest_prompt or "").strip():
            prev_text = str(prior_users[0]["content"])
            _, previous_style, _, _ = analyze_message_style(prev_text)

    switched = bool(previous_style and previous_style != style_label)

    return MultilingualTurnProfile(
        detected_languages=detected_langs,
        style_label=style_label,
        is_code_switched=is_code_switched,
        is_transliterated=is_transliterated,
        preferred_response_language=preferred_lang,
        previous_style=previous_style,
        switched_language=switched,
    )
