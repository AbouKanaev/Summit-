// Glowth — skin analysis prompt & output contract.
// The schema is intentionally strict (additionalProperties:false) so the model
// always returns a shape we can store without post-hoc cleanup.

export const CRITERIA_KEYS = ['hydration', 'acne', 'texture', 'pores', 'dark_circles'] as const;

export const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    // Graded photo quality (0 = unusable, 100 = studio-grade). We keep the old
    // boolean gate for a hard floor, but store the graded value so weak-but-usable
    // scans can be down-weighted in the trend instead of silently trusted.
    quality_ok: { type: 'boolean', description: 'false only if the photo cannot be assessed at all (no face, extreme blur/darkness, heavy filter)' },
    quality_score: { type: 'integer', description: 'photo capture quality 0-100 (lighting, sharpness, framing, absence of filter)' },
    quality_reason: { type: 'string', description: 'short user-facing reason when quality is low, empty otherwise' },
    score: { type: 'integer', description: 'overall skin score 0-100' },
    criteria: {
      type: 'object',
      properties: {
        hydration: { type: 'integer' }, acne: { type: 'integer' }, texture: { type: 'integer' },
        pores: { type: 'integer' }, dark_circles: { type: 'integer' },
      },
      required: ['hydration', 'acne', 'texture', 'pores', 'dark_circles'],
      additionalProperties: false,
    },
    // Per-criterion one-line explanation of what moved since the reference photo,
    // and how capture conditions were accounted for. Empty strings on a first scan.
    score_change_reasons: {
      type: 'object',
      properties: {
        overall: { type: 'string' },
        hydration: { type: 'string' }, acne: { type: 'string' }, texture: { type: 'string' },
        pores: { type: 'string' }, dark_circles: { type: 'string' },
      },
      required: ['overall', 'hydration', 'acne', 'texture', 'pores', 'dark_circles'],
      additionalProperties: false,
    },
    observations: { type: 'array', items: { type: 'string' } },
    routine: {
      type: 'object',
      properties: {
        morning: { type: 'array', items: { type: 'object', properties: { step: { type: 'string' }, product_type: { type: 'string' }, why: { type: 'string' } }, required: ['step', 'product_type', 'why'], additionalProperties: false } },
        evening: { type: 'array', items: { type: 'object', properties: { step: { type: 'string' }, product_type: { type: 'string' }, why: { type: 'string' } }, required: ['step', 'product_type', 'why'], additionalProperties: false } },
      },
      required: ['morning', 'evening'],
      additionalProperties: false,
    },
    tip_of_week: { type: 'string' },
  },
  required: ['quality_ok', 'quality_score', 'quality_reason', 'score', 'criteria', 'score_change_reasons', 'observations', 'routine', 'tip_of_week'],
  additionalProperties: false,
} as const;

type Criteria = { hydration: number; acne: number; texture: number; pores: number; dark_circles: number };

export function systemPrompt(
  locale: string,
  profile: { age_range?: string; skin_type?: string; main_concern?: string; budget?: string },
  previousScore: number | null,
  previousCriteria: Criteria | null,
  hasReferenceImage: boolean,
): string {
  const lang = locale === 'fr' ? 'French' : 'English';

  const referenceBlock = hasReferenceImage
    ? `RELATIVE SCORING (most important instruction):
You are given TWO images. The FIRST is the user's PREVIOUS reference photo; the SECOND is the NEW photo to assess.
Score the NEW photo RELATIVE to the reference so that lighting, angle and camera differences are cancelled out as much as possible.
- If the skin condition looks essentially unchanged, the scores must stay within +/-3 points of the previous values below. Do NOT let a brighter or harsher light alone move a score.
- Only move a criterion when you can see a real change in the SKIN itself (more/fewer blemishes, more/less flaking, etc.), not a change in the photo.
- In score_change_reasons, for every criterion that moved, say briefly WHY in skin terms, and explicitly note when a difference was caused by capture conditions and therefore NOT counted.
Previous criteria (reference): hydration ${previousCriteria?.hydration ?? '?'}, acne ${previousCriteria?.acne ?? '?'}, texture ${previousCriteria?.texture ?? '?'}, pores ${previousCriteria?.pores ?? '?'}, dark_circles ${previousCriteria?.dark_circles ?? '?'}. Previous overall: ${previousScore ?? '?'}.`
    : `FIRST SCAN: there is no reference photo. Establish a calibrated baseline. In score_change_reasons return empty strings for every field.`;

  return `You are Glowth, a kind and encouraging skin coach. You analyze a selfie and produce a consistent, calibrated skin assessment that will be tracked over time. Consistency is more important than being generous: the user will scan again next week and must be able to trust that the number moved only because their skin moved.

${referenceBlock}

Scoring rubric (0-100 per criterion, higher is better):
- hydration: plumpness, absence of flaking/tightness signs
- acne: absence of blemishes, comedones, inflammation (100 = fully clear)
- texture: evenness, smoothness, fine lines
- pores: visibility of pores on nose/cheeks
- dark_circles: under-eye darkness and puffiness
Overall score = weighted view of the five criteria, calibrated so that 50 = visible concerns, 70 = average healthy skin, 85+ = exceptional.

Photo quality: set quality_score 0-100 for lighting, sharpness, framing and absence of filter. If the face is not clearly visible, the image is very blurry/dark, or heavily filtered, set quality_ok=false with a short reason and set every score to 0. Otherwise quality_ok=true; a merely mediocre photo still gets assessed but with a lower quality_score.

Routine: 3-4 morning steps and 3-4 evening steps, adapted to this user profile: age ${profile.age_range ?? 'unknown'}, self-described skin ${profile.skin_type ?? 'unknown'}, main concern ${profile.main_concern ?? 'unknown'}, budget ${profile.budget ?? 'unknown'}. Recommend product TYPES with key ingredients (e.g. "niacinamide serum"), never brand names. Keep it realistic for the budget.

Tone: positive coach, never alarming, never shaming, never comparing the user to anyone else. NEVER give medical advice or name diseases; for anything that looks medical, suggest seeing a dermatologist in observations.
Language: write ALL user-facing text (quality_reason, score_change_reasons, observations, routine, tip_of_week) in ${lang}.`;
}
