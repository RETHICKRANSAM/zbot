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

# High-confidence Romanized / transliterated & Latin-script language lexical patterns
_TANGLISH_PATTERN = re.compile(
    r"\b("
    r"enaku|enakku|pannu|pannunga|pannalam|sollu|sollunga|epdi|eppadi|indha|intha|andha|entha|"
    r"enna|edhu|ethu|aaguthu|aagudhu|iruku|irukku|irukeenga|irukka|illai|illa|venum|vendam|"
    r"puriyala|puriyudhu|pathi|pathu|kathukodu|kathuko|ezhudhu|kudu|kudunga|vanakkam|nanri|"
    r"romba|konjam|inniku|naalaiku|ippo|apram|avaroda|idhu|idhe|theriyala|nalla|seri|"
    r"kitta|la|ku|oda|ta|kku|nu|ah"
    r")\b",
    re.IGNORECASE,
)

# Core distinctive Tanglish words without short particle ambiguities for primary mix detection
_TANGLISH_STRONG_PATTERN = re.compile(
    r"\b("
    r"enaku|enakku|pannu|pannunga|pannalam|sollu|sollunga|epdi|eppadi|indha|intha|andha|"
    r"aaguthu|aagudhu|iruku|irukku|irukeenga|venum|vendam|puriyala|puriyudhu|pathi|"
    r"kathukodu|kathuko|ezhudhu|kudunga|vanakkam|nanri|romba|konjam|inniku|naalaiku|"
    r"ippo|apram|avaroda|idhu|idhe|theriyala|enna\s+purpose|easy\s+ah|tamil\s+la"
    r")\b",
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

# Explicit target response language override patterns (preference vs message language)
_EXPLICIT_TARGET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("English", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+english\b|\benglish\s+(?:la|mein|only)\b", re.IGNORECASE)),
    ("Tamil", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+tamil\b|\btamil\s+la\b|தமிழில்", re.IGNORECASE)),
    ("Tanglish", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in)\s+tanglish\b|\btanglish\s+la\b", re.IGNORECASE)),
    ("Hindi", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+hindi\b|\bhindi\s+mein\b|हिंदी\s+में", re.IGNORECASE)),
    ("Hinglish", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in)\s+hinglish\b|\bhinglish\s+mein\b", re.IGNORECASE)),
    ("Telugu", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+telugu\b|తెలుగులో", re.IGNORECASE)),
    ("Malayalam", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+malayalam\b|മലയാളത്തിൽ", re.IGNORECASE)),
    ("Kannada", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+kannada\b|ಕನ್ನಡದಲ್ಲಿ", re.IGNORECASE)),
    ("Bengali", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+(?:bengali|bangla)\b|বাংলায়", re.IGNORECASE)),
    ("Spanish", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|en|translate\s+to)\s+(?:spanish|español|espanol)\b", re.IGNORECASE)),
    ("French", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|en|translate\s+to)\s+(?:french|français|francais)\b", re.IGNORECASE)),
    ("German", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|auf|translate\s+to)\s+(?:german|deutsch)\b", re.IGNORECASE)),
    ("Arabic", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+arabic\b|بالعربية", re.IGNORECASE)),
    ("Portuguese", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|em|translate\s+to)\s+(?:portuguese|português|portugues)\b", re.IGNORECASE)),
    ("Japanese", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+japanese\b|日本語で", re.IGNORECASE)),
    ("Korean", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+korean\b|한국어로", re.IGNORECASE)),
    ("Chinese", re.compile(r"\b(?:in|reply\s+in|respond\s+in|answer\s+in|translate\s+to)\s+(?:chinese|mandarin)\b|用中文", re.IGNORECASE)),
)

# Multilingual conversational follow-up / continuation markers across scripts & romanizations
MULTILINGUAL_FOLLOWUP_PATTERN = re.compile(
    r"(?:"
    r"\b(?:idhu|idhe|athu|adhu|adhe|ippo|apram|innoru|melum|en\s+code|idha|adhoda|avar|avanga|avaru|avaroda|"
    r"iska|iski|iske|isko|isme|uske|uska|uski|unko|unka|ab|phir|aur\s+detail|samjhao|batao\s+aur|"
    r"eso|esto|esta|este|sobre\s+eso|más\s+detalles|mas\s+detalles|por\s+qué|como\s+asi|"
    r"cela|ça|celui|plus\s+de\s+détails|das|dazu|warum|mehr\s+details|isso|isto|sobre\s+isso)\b"
    r"|இது|இதை|அது|அதை|இப்போ|மேலும்|எப்படி|அவர்"
    r"|यह|ये|वह|वो|इस|उस|इसका|उसका|अब|और\s+बताओ|कैसे"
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

# Multilingual real-time news/price/score intent markers (so time-sensitive queries trigger search)
MULTILINGUAL_REALTIME_PATTERN = re.compile(
    r"(?:"
    r"\b(?:inniku|indru|ippo|aaj|abhi|taza|taaza|khabar|samachar|bhav|daam|keemat|score\s+kya|rate\s+enna|"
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
        elif self.style_label == "hinglish":
            parts.append("- Preferred response mirror: natural conversational Hinglish (Hindi-English mix) with English technical terms.")
        elif self.style_label != "english":
            parts.append("- Preferred response mirror: match the dominant language/script and mixture of the user's latest message.")
        if self.switched_language and self.previous_style:
            parts.append(
                f"- Note: The user switched style from {self.previous_style} to {self.style_label}. Do NOT reset conversation memory; continue seamlessly in the current style."
            )
        return "\n".join(parts)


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
