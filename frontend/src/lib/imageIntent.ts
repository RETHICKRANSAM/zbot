const CODE_OR_CONCEPT_GUARD =
  /^\s*(?:explain|what\s+is|what\s+are|how\s+do|how\s+does|how\s+to|why\s+do|why\s+does|tell\s+me\s+about|describe\s+how|write\s+(?:a\s+|an\s+)?(?:python|js|javascript|typescript|java|c\+\+|html|css|sql|code|program|script|function|class|component|react)|build\s+a\s+docker|fix\s|debug\s)/i;

const TECHNICAL_IMAGE_TERM_GUARD =
  /\b(?:docker\s+image|iso\s+image|disk\s+image|container\s+image|vm\s+image|image\s+tag|react\s+component|python\s+script|html\s+code|css\s+style|svg\s+code|matplotlib|turtle|graphviz|mermaid)\b/i;

const IMAGE_VERB_NOUN_PATTERN =
  /^\s*(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+|i\s+want\s+(?:you\s+)?to\s+|help\s+me\s+)?(?:create|generate|make|draw|paint|sketch|render|design|produce|illustrate)\s+(?:me\s+)?(?:(?:a|an|some|the)\s+)?(?:[a-z0-9-]+\s+){0,4}?(?:image|images|picture|pictures|pic|pics|photo|photos|photograph|photographs|illustration|illustrations|artwork|drawing|painting|sketch|wallpaper|poster|portrait|avatar|logo|icon|scene|scenary|scenery)\b/i;

const DIRECT_DRAW_PATTERN =
  /^\s*(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:draw|paint|sketch|illustrate)\s+(?:me\s+)?(?:a|an|the)\s+\S+/i;

const SHOW_ME_IMAGE_PATTERN =
  /^\s*(?:please\s+|can\s+you\s+)?show\s+me\s+(?:a|an)\s+(?:image|picture|photo|illustration|drawing)\s+of\b/i;

/**
 * Detect whether a user message in Z Chatbot requests actual image generation
 * (so it routes directly to the Gemini image service instead of text-only chat).
 */
export function detectImageGenerationIntent(prompt: string): boolean {
  const cleaned = (prompt || '').trim();
  if (!cleaned) return false;
  if (CODE_OR_CONCEPT_GUARD.test(cleaned) || TECHNICAL_IMAGE_TERM_GUARD.test(cleaned)) {
    return false;
  }
  return (
    IMAGE_VERB_NOUN_PATTERN.test(cleaned) ||
    DIRECT_DRAW_PATTERN.test(cleaned) ||
    SHOW_ME_IMAGE_PATTERN.test(cleaned)
  );
}
