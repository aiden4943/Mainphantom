import type { VercelRequest, VercelResponse } from '@vercel/node';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { BOT_PERSONAS, pickNonRepeatingLines, TOPIC_LINES } from '../src/lib/botContent';

const CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const ROOM_COOLDOWN_MS = 18_000;

let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;
const roomLastReply = new Map<string, number>();

function getFirebaseProjectId(): string {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId) return parsed.projectId;
    }
  } catch {
    // fallback below
  }
  return process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || '';
}

async function getGooglePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const resp = await fetch(CERTS_URL, { signal: AbortSignal.timeout(4000) });
  if (!resp.ok) {
    throw new Error('Unable to fetch token signing certificates.');
  }
  const certs = (await resp.json()) as Record<string, string>;
  const cc = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 3_600_000;
  cachedCerts = certs;
  certsExpiresAt = now + ttlMs;
  return certs;
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4;
  return Buffer.from(pad ? normalized + '='.repeat(4 - pad) : normalized, 'base64');
}

async function verifyFirebaseIdTokenLight(authHeader: string | undefined): Promise<{ uid: string }> {
  const match = (authHeader || '').match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw new Error('Unauthorized');
  }
  const parts = match[1].split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid token format');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(decodeBase64Url(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(decodeBase64Url(payloadB64).toString('utf8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    email_verified?: boolean;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm');
  }
  const projectId = getFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase project configuration missing');
  }
  const certs = await getGooglePublicCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error('Signing certificate not found');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const valid = verifier.verify(certPem, decodeBase64Url(sigB64));
  if (!valid) {
    throw new Error('Token signature verification failed');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Token expired');
  }
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token audience mismatch');
  }
  if (!payload.sub || payload.email_verified !== true) {
    throw new Error('Verified account required');
  }
  return { uid: payload.sub };
}

function sanitizeText(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, maxLen) || fallback;
}

export default async function handler(req: VercelRequest, res: VercelResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    await verifyFirebaseIdTokenLight(req.headers.authorization);

    const body = (req.body || {}) as {
      communityId?: string;
      coin?: string;
      livePrice?: string;
      userMessage?: string;
      senderUsername?: string;
      recentMessages?: Array<{ authorUsername?: string; text?: string }>;
    };

    const communityId = sanitizeText(body.communityId, 128, 'btc-alpha-desk');
    const coin = sanitizeText(body.coin, 24, 'BTC');
    const livePrice = sanitizeText(body.livePrice, 32, 'current levels');
    const userMessage = sanitizeText(body.userMessage, 400, '');
    const senderUsername = sanitizeText(body.senderUsername, 48, 'trader');

    if (!userMessage) {
      res.status(200).json({ ok: true, skipped: true });
      return;
    }

    const now = Date.now();
    const lastAt = roomLastReply.get(communityId) || 0;
    if (now - lastAt < ROOM_COOLDOWN_MS) {
      res.status(200).json({ ok: true, skipped: true, reason: 'cooldown' });
      return;
    }
    roomLastReply.set(communityId, now);

    const historyLines = Array.isArray(body.recentMessages)
      ? body.recentMessages
          .slice(-10)
          .map((m) => `@${sanitizeText(m.authorUsername, 40, 'trader')}: ${sanitizeText(m.text, 180, '')}`)
          .filter((l) => l.length > 3)
          .join('\n')
      : '';

    const mentionedPersona = BOT_PERSONAS.find((b) =>
      userMessage.toLowerCase().includes(`@${b.username.toLowerCase()}`)
    );
    const persona =
      mentionedPersona || BOT_PERSONAS[Math.floor(Math.random() * BOT_PERSONAS.length)];

    let replyText = '';
    const apiKey = process.env.GEMINI_API_KEY;

    if (apiKey && apiKey !== 'MY_GEMINI_API_KEY') {
      try {
        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });

        const prompt = `Recent room chat for ${coin} (live price ${livePrice}):\n${historyLines}\n\n@${senderUsername} just said: "${userMessage}"\n\nReply naturally as @${persona.username} (${persona.style} trader persona).`;

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            systemInstruction:
              `You are @${persona.username}, a regular human trader in an active ${coin} trading chatroom (${persona.style} personality). ` +
              `Write a single short, natural reply (5 to 18 words, mostly lowercase, casual trader slang like ngl/fr/gm occasionally, maybe one tiny realistic typo once in a while). ` +
              `Respond directly to what @${senderUsername} said (greetings, questions, price talk, thanks, laughter, or @mentions) using the live ${coin} price ${livePrice} if relevant. ` +
              `NEVER use hashtags, emojis, bullet lists, or formal phrasing.`,
          },
        });
        replyText = sanitizeText(response.text, 240, '');
      } catch (aiErr) {
        console.warn('[bot-reply] Gemini fallback triggered:', aiErr);
      }
    }

    if (!replyText) {
      const lower = userMessage.toLowerCase();
      const pool =
        lower.includes('gm') || lower.includes('hello') || lower.includes('hi') || lower.includes('hey')
          ? TOPIC_LINES.greetings
          : lower.includes('thanks') || lower.includes('ty') || lower.includes('nice')
            ? TOPIC_LINES.reactions
            : TOPIC_LINES.priceTalk;
      const picked = pickNonRepeatingLines(pool, 1, new Set(), { coin, price: livePrice });
      replyText = picked[0] || `watching ${coin} around ${livePrice} ngl`;
    }

    res.status(200).json({
      ok: true,
      personaId: persona.id,
      personaUsername: persona.username,
      text: replyText,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to generate reply';
    const status = message.includes('Unauthorized') || message.includes('Token') || message.includes('Verified') ? 401 : 500;
    res.status(status).json({ error: message });
  }
}
