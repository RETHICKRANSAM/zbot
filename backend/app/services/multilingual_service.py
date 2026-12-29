from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

# Unicode script detectors for exact non-Latin script recognition
_SCRIPT_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("tamil_script", re.compile(r"[\u0B80-\u0BFF]")),
    ("telugu_script", re.compile(r"[\u0C00-\u0C7F]")),
    ("malayalam_script", re.compile(r"[\u0D00-\u0D7F]")),
    ("kannada_script", re.compile(r"[\u0C80-\u0CFF]")),
    ("gujarati_script", re.compile(r"[\u0A80-\u0AFF]")),
    ("punjabi_script", re.compile(r"[\u0A00-\u0A7F]")),
    ("odia_script", re.compile(r"[\u0B00-\u0B7F]")),
    ("bengali_script", re.compile(r"[\u0980-\u09FF]")),
    ("hindi_script", re.compile(r"[\u0900-\u0963\u0966-\u097F]")),
    ("arabic_script", re.compile(r"[\u0600-\u06FF]")),
    ("japanese_script", re.compile(r"[\u3040-\u30FF]")),
    ("korean_script", re.compile(r"[\uAC00-\uD7AF\u1100-\u11FF]")),
    ("chinese_script", re.compile(r"[\u4E00-\u9FFF]")),
)

# Disambiguators for scripts shared by multiple requested languages
# Marathi shares Devanagari (\u0900-\u097F) with Hindi.
_MARATHI_SCRIPT_CUE_PATTERN = re.compile(
    r"(?:\u0933|"
    r"(?:^|[\s.,!?;:\"'()\-])"
    r"(?:आहे|आहेत|नाही|मला|तुला|तुम्ही|तुम्हाला|कसे|कसा|कशी|काय|सांगा|मराठी|"
    r"मराठीत|झाले|झाला|आणि|माझे|माझी|तुझे|घ्या|द्या|म्हणजे|छान|करायचे|समजावून)"
    r"(?=$|[\s.,!?;:\"'()\-।]))"
)

# Assamese shares Bengali-Assamese script (\u0980-\u09FF) with Bengali; \u09F0 (ৰ) and \u09F1 (ৱ) are Assamese-only.
_ASSAMESE_SCRIPT_CUE_PATTERN = re.compile(
    r"(?:[\u09F0\u09F1]|"
    r"(?:^|[\s.,!?;:\"'()\-])"
    r"(?:মই|আপুনি|কেনে|অসমীয়া|অসমীয়াত|কওক|বুজাওক|নাই|কিয়|আছে|কেনে\s+আছা)"
    r"(?=$|[\s.,!?;:\"'()\-।]))"
)

# Urdu shares Perso-Arabic script (\u0600-\u06FF) with Arabic; extended Nastaliq letters + core words disambiguate cleanly.
_URDU_SCRIPT_CUE_PATTERN = re.compile(
    r"(?:[\u0679\u0688\u0691\u06BA\u06BE\u06C1\u06D2\u06D3\u067E\u0686\u0698\u06AF\u06CC\u06A9]|"
    r"(?:^|[\s.,!?;:\"'()\-،؟])"
    r"(?:اردو|میں|ہے|ہیں|کیا|کیسے|مجھے|آپ|نہیں|شکریہ|بتائیں|سمجھائیں|اور|مہربانی)"
    r"(?=$|[\s.,!?;:\"'()\-،؟]))"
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

# Distinctive Latin-script transliteration cues for the remaining requested Indic/Urdu languages
# (carefully chosen to avoid English, Tanglish, and Hinglish false-positive overlaps).
_INDIC_URDU_TRANSLIT_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "telugu_translit",
        re.compile(
            r"\b(?:naaku|cheppu|cheppandi|ela\s+undi|ardham|kavali|ledhu|emiti|"
            r"cheyandi|cheyyi|choodandi|dhanyavadalu|telugu\s+lo|meeru|nenu|"
            r"ikkada|akkada|evaru|epudu|ekkada|bagunnara|namaskaram)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "malayalam_translit",
        re.compile(
            r"\b(?:enikku|eniku|parayu|parayoo|engane|enthannu|enthanu|manasilayilla|"
            r"manasilayi|sukhamano|malayalam\s+il|cheyyamo|cheyyuka|njan|ningal|"
            r"ivide|avide|evide|eppol|kurachu)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "kannada_translit",
        re.compile(
            r"\b(?:nanage|nanu|heli|helu|hegiddira|hege|gottu|gottilla|beku|beda|"
            r"maadi|maadu|kannada\s+dalli|dhanyavadagalu|namaskara|nimage|neevu|"
            r"illi|alli|elli|yaake|arthavaythu|arthagilla)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "bengali_translit",
        re.compile(
            r"\b(?:amar|tomar|apnar|kemon|achen|acho|korun|koro|bolun|bujhiye|"
            r"bujhlam|kibhabe|ki\s+bhabe|keno|kothay|dhonnobad|nomoshkar|"
            r"bangla\s+te|bhalo|parbona|shekhao|shekhan|dorkar|shudhu)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "marathi_translit",
        re.compile(
            r"\b(?:mala|tula|tumhala|tumhi|aahe|aahet|ahe|sanga|sangaa|"
            r"marathi\s+madhe|mhanje|zhala|zala|karaycha|krupaya|chhaan|shika)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "gujarati_translit",
        re.compile(
            r"\b(?:tamne|tame|chhe|nathi|kem\s+chho|kem\s+cho|samjavo|shikhvo|"
            r"gujarati\s+ma|aabhar|majama|kyare|karvu)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "punjabi_translit",
        re.compile(
            r"\b(?:mainu|tuhanu|tusi|dasso|kiddan|kiven|kiwen|sat\s+sri\s+akal|"
            r"punjabi\s+vich|vadiya|changa|kithe|kadon)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "odia_translit",
        re.compile(
            r"\b(?:mote\s+kuha|kuhantu|kemiti|achanti|achhi|odia\s+re|oriya\s+re|"
            r"dhanyabad|bujhau|karantu|kouthi|kebe|kahinki)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "assamese_translit",
        re.compile(
            r"\b(?:axomiya|oxomiya|assamese\s+ot|apuni|kene\s+ase|kene\s+asa|"
            r"kouk|korok|bujai\s+diya|xikauk|dhonyobad|nomoskar|ketiya|kiyo)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "urdu_translit",
        re.compile(
            r"\b(?:urdu\s+mein|assalamu\s+alaikum|meharbani|batayein|samjhayein|"
            r"zyada|zaroor|jazakallah|alhamdulillah|khuda\s+hafiz|allah\s+hafiz|"
            r"aapka|aapki)\b",
            re.IGNORECASE,
        ),
    ),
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
    ("Marathi", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+marathi\b|\bmarathi(?:\s+|-)+madhe\b|मराठीत|मराठी\s+मध्ये", re.IGNORECASE)),
    ("Gujarati", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+gujarati\b|\bgujarati(?:\s+|-)+ma\b|ગુજરાતીમાં", re.IGNORECASE)),
    ("Punjabi", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+punjabi\b|\bpunjabi(?:\s+|-)+vich\b|ਪੰਜਾਬੀ\s+ਵਿੱਚ", re.IGNORECASE)),
    ("Odia", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+(?:odia|oriya)\b|\b(?:odia|oriya)(?:\s+|-)+re\b|ଓଡ଼ିଆରେ", re.IGNORECASE)),
    ("Assamese", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+(?:assamese|axomiya)\b|\bassamese(?:\s+|-)+ot\b|অসমীয়াত", re.IGNORECASE)),
    ("Urdu", re.compile(rf"\b{_TARGET_VERB_PREFIX}\s+urdu\b|\burdu(?:\s+|-)+mein\b|اردو\s+میں", re.IGNORECASE)),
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
    r"namaskaram|bagunnara|dhanyavadalu|"
    r"sukhamano|nandi|"
    r"namaskara|hegiddira|dhanyavadagalu|"
    r"nomoshkar|kemon\s+achen|kemon\s+acho|dhonnobad|"
    r"kem\s+chho|kem\s+cho|aabhar|"
    r"sat\s+sri\s+akal|kiddan|"
    r"dhanyabad|kemiti\s+achanti|"
    r"nomoskar|dhonyobad|kene\s+ase|"
    r"assalamu\s+alaikum|khuda\s+hafiz|allah\s+hafiz|meharbani|"
    r"hola|buenos\s+d[ií]as|buenas\s+tardes|buenas\s+noches|gracias|qu[eé]\s+tal|"
    r"bonjour|salut|bonsoir|merci|comment\s+[çc]a\s+va|"
    r"hallo|guten\s+tag|guten\s+morgen|danke|wie\s+geht'?s|"
    r"ol[aá]|bom\s+dia|obrigado|obrigada|tudo\s+bem|"
    r"kamusta|kumusta|salamat|mabuhay|"
    r"marhaba|ahlan|salam|shukran|"
    r"வணக்கம்|நன்றி|எப்படி\s+இருக்கீங்க|"
    r"नमस्ते|नमस्कार|धन्यवाद|कैसे\s+हो|"
    r"నమస్కారం|ధన్యవాదాలు|"
    r"നമസ്കാരം|നന്ദി|"
    r"ನಮಸ್ಕಾರ|ಧನ್ಯವಾದಗಳು|"
    r"নমস্কার|ধন্যবাদ|"
    r"નમસ્તે|આભાર|"
    r"ਸਤ\s+ਸ੍ਰੀ\s+ਅਕਾਲ|ਧੰਨਵਾਦ|"
    r"ନମସ୍କାର|ଧନ୍ୟବାଦ|"
    r"নমস্কাৰ|ধন্যবাদ|"
    r"السلام\s+علیکم|آداب|شکریہ|"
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
    r"search\s+(?:pannu|pannunga|karo)|online\s+la\s+thedu|news\s+(?:enna|sollu|sollunga|kya|batao)|"
    r"(?:ai|tech|technology|latest|breaking|today'?s?)\s+news|"
    r"hoy|ahora|noticias|precio|clima|pron[oó]stico|hoy\s+en\s+d[ií]a|"
    r"aujourd'hui|maintenant|actualit[eé]s|prix|m[eé]t[eé]o|"
    r"heute|jetzt|nachrichten|preis|wetter|"
    r"hoje|agora|not[ií]cias|pre[cç]o)\b"
    r"|இன்று|இப்போது|செய்தி|செய்திகள்|இணையத்தில்\s+தேடு|தேடு|விலை|தற்போதைய"
    r"|आज|अभी|ताजा\s+खबर|खबरें|समाचार|कीमत|भाव|मौसम"
    r"|اليوم|الآن|أخبار|سعر|الطقس"
    r"|今日|最新|ニュース|価格|天気"
    r"|오늘|최신|뉴스|가격|날씨"
    r"|今天|最新|新闻|价格|天气"
    r")",
    re.IGNORECASE,
)

MULTILINGUAL_CORE_SYSTEM_INSTRUCTIONS = (
    "\n\nMultilingual, Transliteration & Code-Switching Intelligence:\n"
    "- Understand and respond naturally across all 15 primary supported languages (English, Tamil, Tanglish, Hindi, "
    "Hinglish, Telugu, Malayalam, Kannada, Bengali, Marathi, Gujarati, Punjabi, Odia, Assamese, Urdu) plus Spanish, "
    "French, German, Arabic, Chinese, Japanese, Korean, Portuguese, Tagalog, and others.\n"
    "- Seamlessly understand both native scripts (e.g., Tamil தமிழ், Devanagari हिन्दी/मराठी, Telugu తెలుగు, Malayalam മലയാളം, "
    "Kannada ಕನ್ನಡ, Bengali বাংলা, Gujarati ગુજરાતી, Gurmukhi ਪੰਜਾਬੀ, Odia ଓଡ଼ିଆ, Assamese অসমীয়া, Urdu اردو, Arabic العربية, CJK) "
    "and Latin-script transliterations (e.g., 'Enakku Python kathukodu', 'Mujhe Python sikhao').\n"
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
    "mr": "mr",
    "mar": "mr",
    "marathi": "mr",
    "gu": "gu",
    "guj": "gu",
    "gujarati": "gu",
    "pa": "pa",
    "pan": "pa",
    "punjabi": "pa",
    "or": "or",
    "ori": "or",
    "ory": "or",
    "odia": "or",
    "oriya": "or",
    "as": "as",
    "asm": "as",
    "assamese": "as",
    "axomiya": "as",
    "ur": "ur",
    "urd": "ur",
    "urdu": "ur",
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
    elif normalized in {"telugu", "telugu_script", "telugu_english", "telugu_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Telugu (తెలుగు), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"malayalam", "malayalam_script", "malayalam_english", "malayalam_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Malayalam (മലയാളം), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"kannada", "kannada_script", "kannada_english", "kannada_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Kannada (ಕನ್ನಡ), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"bengali", "bengali_script", "bengali_english", "bengali_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Bengali (বাংলা), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"marathi", "marathi_script", "marathi_english", "marathi_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Marathi (मराठी), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"gujarati", "gujarati_script", "gujarati_english", "gujarati_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Gujarati (ગુજરાતી), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"punjabi", "punjabi_script", "punjabi_english", "punjabi_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Punjabi (ਪੰਜਾਬੀ), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"odia", "odia_script", "odia_english", "odia_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Odia (ଓଡ଼ିଆ), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"assamese", "assamese_script", "assamese_english", "assamese_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Assamese (অসমীয়া), "
            "keeping standard English technical and programming terms intact."
        )
    elif normalized in {"urdu", "urdu_script", "urdu_english", "urdu_translit"}:
        style_line = (
            "Respond in clear, natural conversational spoken Urdu (اردو), "
            "keeping standard English technical and programming terms intact."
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
            resolved_script = script_name
            if script_name == "hindi_script" and _MARATHI_SCRIPT_CUE_PATTERN.search(cleaned):
                resolved_script = "marathi_script"
            elif script_name == "bengali_script" and _ASSAMESE_SCRIPT_CUE_PATTERN.search(cleaned):
                resolved_script = "assamese_script"
            elif script_name == "arabic_script" and _URDU_SCRIPT_CUE_PATTERN.search(cleaned):
                resolved_script = "urdu_script"
            scripts_found.append(resolved_script)
            signals.append(resolved_script)

    has_latin = bool(re.search(r"[A-Za-z]", cleaned))
    tanglish_hit = bool(_TANGLISH_STRONG_PATTERN.search(cleaned))
    hinglish_hit = bool(_HINGLISH_STRONG_PATTERN.search(cleaned))
    spanish_hit = bool(_SPANISH_PATTERN.search(cleaned))
    taglish_hit = bool(_TAGLISH_PATTERN.search(cleaned))
    french_hit = bool(_FRENCH_PATTERN.search(cleaned))
    german_hit = bool(_GERMAN_PATTERN.search(cleaned))
    portuguese_hit = bool(_PORTUGUESE_PATTERN.search(cleaned))
    arabic_roman_hit = bool(_ARABIC_ROMANIZED_PATTERN.search(cleaned))
    indic_urdu_translit_hits: list[str] = [
        sig_name for sig_name, pat in _INDIC_URDU_TRANSLIT_PATTERNS if pat.search(cleaned)
    ]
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
    signals.extend(indic_urdu_translit_hits)
    if english_hit and has_latin:
        signals.append("english")

    if not signals and has_latin:
        signals.append("english")

    unique_signals = tuple(dict.fromkeys(signals))
    non_english_signals = [s for s in unique_signals if s != "english"]
    non_english_families = list(
        dict.fromkeys(s.replace("_script", "").replace("_translit", "") for s in non_english_signals)
    )
    is_transliterated = tanglish_hit or hinglish_hit or arabic_roman_hit or bool(indic_urdu_translit_hits)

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
    elif len(scripts_found) == 1 and has_latin:
        family = scripts_found[0].replace("_script", "")
        style_label = f"{family}_english"
    elif spanish_hit and english_hit:
        style_label = "spanglish"
    elif len(non_english_signals) == 1:
        style_label = non_english_signals[0]
    else:
        style_label = "english"

    if style_label.endswith("_english") and "english" not in unique_signals:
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
