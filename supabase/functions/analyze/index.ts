import { createClient } from 'jsr:@supabase/supabase-js@2';
import { OUTPUT_SCHEMA, systemPrompt } from './prompt.ts';
import { needsSecondPass, mergeResults } from './merge.ts';

const ANTHROPIC_KEY = Deno.env.get('ANTHROPIC_API_KEY')!;
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

// Abuse protection (not the freemium plan limit — that lives with the subscription
// layer). Generous enough that a normal weekly-scan user never hits it.
const MAX_SCANS_PER_DAY = 6;
const SCAN_COOLDOWN_SECONDS = 20;

// A usable-but-weak photo is still assessed; below this graded floor we refuse
// so the trend is not polluted. quality_ok=false is the absolute floor above this.
const QUALITY_FLOOR = 35;

// Called from the browser web app, so we must answer CORS preflight and echo
// the headers on every response.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });
}

type ImagePart = { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

function toBase64(buf: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

function mediaTypeFor(path: string): string {
  return path.endsWith('.png') ? 'image/png' : 'image/jpeg';
}

async function callClaude(images: ImagePart[], system: string): Promise<Record<string, unknown>> {
  const label = images.length > 1
    ? 'The first image is the previous reference photo, the second is the new photo. Assess the new photo relative to the reference and return the assessment.'
    : 'Analyze this selfie and return the assessment.';
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: 'claude-sonnet-5',
        max_tokens: 3000,
        system,
        output_config: { format: { type: 'json_schema', schema: OUTPUT_SCHEMA }, effort: 'medium' },
        messages: [{ role: 'user', content: [...images, { type: 'text', text: label }] }],
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      if (attempt === 0 && (res.status === 429 || res.status === 529 || res.status >= 500)) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      throw new Error(`anthropic ${res.status}: ${await res.text()}`);
    }
    const msg = await res.json();
    if (msg.stop_reason === 'refusal') throw new Error('analysis refused');
    const text = msg.content.find((b: { type: string }) => b.type === 'text')?.text;
    if (!text) throw new Error('no text block in response');
    return JSON.parse(text);
  }
}

function validate(r: Record<string, unknown>): void {
  const c = r.criteria as Record<string, number> | undefined;
  if (!c) throw new Error('missing criteria');
  const nums = [r.score as number, r.quality_score as number, c.hydration, c.acne, c.texture, c.pores, c.dark_circles];
  if (nums.some((n) => typeof n !== 'number' || n < 0 || n > 100)) throw new Error('scores out of range');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const admin = createClient(SB_URL, SB_SERVICE);
  let slotId: string | null = null;
  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const userClient = createClient(SB_URL, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData.user) return json({ error: 'unauthorized' }, 401);
    const userId = userData.user.id;

    const { imagePath, locale } = await req.json();
    if (typeof imagePath !== 'string') {
      return json({ error: 'invalid imagePath' }, 400);
    }
    const normalized = imagePath.split('/').filter((seg) => seg !== '' && seg !== '.').join('/');
    if (normalized.includes('..') || !normalized.startsWith(`${userId}/`)) {
      return json({ error: 'invalid imagePath' }, 400);
    }

    // Rate limit atomically BEFORE spending an API call. Consumes a slot; released
    // below only on our own errors, not on a successful (incl. bad-photo) analysis.
    const { data: claimed, error: rlErr } = await admin.rpc('claim_scan_slot', {
      p_user_id: userId, p_max_per_day: MAX_SCANS_PER_DAY, p_min_interval_seconds: SCAN_COOLDOWN_SECONDS,
    });
    if (rlErr) {
      if ((rlErr.message ?? '').includes('rate_limited')) {
        return json({ error: 'rate_limited' }, 429);
      }
      throw rlErr;
    }
    slotId = claimed as string;

    const { data: profile, error: profileErr } = await admin.from('profiles').select('*').eq('id', userId).single();
    if (profileErr) console.error('profile fetch failed', profileErr);

    // Most recent prior scan gives us both the anchor score AND the reference image
    // for relative scoring. We only use good-quality references (>= floor).
    const { data: prev } = await admin.from('scans')
      .select('score, hydration, acne, texture, pores, dark_circles, image_path, quality_score')
      .eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle();
    const previousScore: number | null = prev?.score ?? null;
    const previousCriteria = prev
      ? { hydration: prev.hydration, acne: prev.acne, texture: prev.texture, pores: prev.pores, dark_circles: prev.dark_circles }
      : null;

    const { data: img, error: imgErr } = await admin.storage.from('selfies').download(normalized);
    if (imgErr || !img) return json({ error: 'image not found' }, 404);
    const buf = new Uint8Array(await img.arrayBuffer());
    if (buf.length > 10_000_000) return json({ error: 'image_too_large' }, 400);

    const images: ImagePart[] = [];
    // Reference image first (if the previous scan was good enough to compare against).
    const refUsable = prev?.image_path && (prev.quality_score == null || prev.quality_score >= QUALITY_FLOOR);
    if (refUsable) {
      const { data: refImg } = await admin.storage.from('selfies').download(prev!.image_path);
      if (refImg) {
        images.push({ type: 'image', source: { type: 'base64', media_type: mediaTypeFor(prev!.image_path), data: toBase64(new Uint8Array(await refImg.arrayBuffer())) } });
      }
    }
    images.push({ type: 'image', source: { type: 'base64', media_type: mediaTypeFor(normalized), data: toBase64(buf) } });

    const hasReference = images.length > 1;
    const system = systemPrompt(locale ?? profile?.locale ?? 'en', profile ?? {}, previousScore, previousCriteria, hasReference);
    let result = await callClaude(images, system);

    if (result.quality_ok === false || (typeof result.quality_score === 'number' && result.quality_score < QUALITY_FLOOR)) {
      // Bad photo: user's input, keep the slot consumed (protects the API from
      // bad-photo spam) but store nothing so the trend stays clean.
      slotId = null;
      return json({ quality_ok: false, quality_reason: result.quality_reason ?? '', quality_score: result.quality_score ?? 0 }, 200);
    }
    validate(result);

    if (needsSecondPass(result.score as number, previousScore)) {
      try {
        const second = await callClaude(images, system);
        if (second.quality_ok !== false) {
          validate(second);
          result = mergeResults(result as never, second as never);
        }
      } catch (e) {
        console.error('second pass failed, using first result', e);
      }
    }

    const c = result.criteria as Record<string, number>;
    const { data: scan, error: insErr } = await admin.from('scans').insert({
      user_id: userId, image_path: normalized, score: result.score, quality_score: result.quality_score,
      hydration: c.hydration, acne: c.acne, texture: c.texture, pores: c.pores, dark_circles: c.dark_circles,
      observations: result.observations, routine: result.routine,
      score_change_reasons: result.score_change_reasons ?? {}, tip_of_week: result.tip_of_week ?? '',
    }).select().single();
    if (insErr) throw insErr;

    slotId = null; // successful analysis: keep the slot consumed
    return json({ quality_ok: true, scan, tip_of_week: result.tip_of_week }, 200);
  } catch (e) {
    console.error(e);
    if (slotId) await admin.rpc('release_scan_slot', { p_slot_id: slotId }).catch(() => {});
    return json({ error: 'analysis_failed' }, 500);
  }
});
