export interface BotPersona {
  id: string;
  username: string;
  style: 'cautious' | 'hype' | 'newbie' | 'veteran' | 'skeptic';
  color: string;
}

export const BOT_PERSONAS: BotPersona[] = [
  { id: 'bot_nexus_tap', username: 'nexus_tap', style: 'hype', color: '#3B82F6' },
  { id: 'bot_memfucers', username: 'memfucers', style: 'newbie', color: '#22C55E' },
  { id: 'bot_vitalbriar', username: 'vitalbriar', style: 'veteran', color: '#AB9FF2' },
  { id: 'bot_zeta_quant', username: 'zeta_quant', style: 'cautious', color: '#F59E0B' },
  { id: 'bot_prism_labs', username: 'prism_labs', style: 'hype', color: '#EC4899' },
  { id: 'bot_orion_flo', username: 'orion_flo', style: 'veteran', color: '#14B8A6' },
  { id: 'bot_crest_cap', username: 'crest_cap', style: 'cautious', color: '#8B5CF6' },
  { id: 'bot_babaldi6', username: 'babaldi6', style: 'newbie', color: '#10B981' },
  { id: 'bot_tunde_btc', username: 'tunde_btc', style: 'veteran', color: '#F97316' },
  { id: 'bot_echo_tape', username: 'echo_tape', style: 'cautious', color: '#6366F1' },
  { id: 'bot_ridge_labs', username: 'ridge_labs', style: 'veteran', color: '#06B6D4' },
  { id: 'bot_kinetic_trades', username: 'kinetic_trades', style: 'hype', color: '#EF4444' },
  { id: 'bot_pulse_labs', username: 'pulse_labs', style: 'cautious', color: '#84CC16' },
  { id: 'bot_apex_trades', username: 'apex_trades', style: 'veteran', color: '#D946EF' },
  { id: 'bot_zen_quant', username: 'zen_quant', style: 'cautious', color: '#0EA5E9' },
  { id: 'bot_velo_desk70', username: 'velo_desk70', style: 'hype', color: '#22C55E' },
  { id: 'bot_evang444', username: 'evang444', style: 'hype', color: '#EAB308' },
  { id: 'bot_nova_scalp78', username: 'nova_scalp78', style: 'hype', color: '#AB9FF2' },
  { id: 'bot_toppip', username: 'toppip', style: 'veteran', color: '#3B82F6' },
  { id: 'bot_kaito_tape', username: 'kaito_tape', style: 'cautious', color: '#10B981' },
  { id: 'bot_sol_flow69', username: 'sol_flow69', style: 'hype', color: '#F97316' },
  { id: 'bot_onyx_fx144', username: 'onyx_fx144', style: 'veteran', color: '#8B5CF6' },
  { id: 'bot_never0000', username: 'never0000', style: 'newbie', color: '#06B6D4' },
  { id: 'bot_elvy', username: 'elvy', style: 'hype', color: '#EC4899' },
  { id: 'bot_zara_zk', username: 'zara_zk', style: 'veteran', color: '#14B8A6' },
  { id: 'bot_kenji_quant', username: 'kenji_quant', style: 'cautious', color: '#6366F1' },
  { id: 'bot_ridge_labs123', username: 'ridge_labs123', style: 'veteran', color: '#84CC16' },
  { id: 'bot_liam_breakout', username: 'liam_breakout', style: 'hype', color: '#22C55E' },
  { id: 'bot_flux_scalp88', username: 'flux_scalp88', style: 'hype', color: '#F59E0B' },
  { id: 'bot_atlas_macro122', username: 'atlas_macro122', style: 'veteran', color: '#0EA5E9' },
  { id: 'bot_lumen_cap66', username: 'lumen_cap66', style: 'cautious', color: '#D946EF' },
  { id: 'bot_gaol', username: 'gaol', style: 'veteran', color: '#3B82F6' },
  { id: 'bot_huibje', username: 'huibje', style: 'hype', color: '#22C55E' },
  { id: 'bot_zuzukaksi', username: 'zuzukaksi', style: 'newbie', color: '#AB9FF2' },
  { id: 'bot_clair', username: 'clair', style: 'cautious', color: '#F59E0B' },
  { id: 'bot_drift_desk', username: 'drift_desk', style: 'veteran', color: '#EC4899' },
  { id: 'bot_kairo_fx', username: 'kairo_fx', style: 'skeptic', color: '#14B8A6' },
  { id: 'bot_nora', username: 'noravault', style: 'cautious', color: '#8B5CF6' },
  { id: 'bot_tako', username: 'tako_sol', style: 'hype', color: '#10B981' },
  { id: 'bot_milo', username: 'milo_trades', style: 'newbie', color: '#F97316' },
  { id: 'bot_veda', username: 'vedamacro', style: 'veteran', color: '#6366F1' },
  { id: 'bot_yuni', username: 'yuni_scalp', style: 'hype', color: '#06B6D4' },
  { id: 'bot_soren', username: 'soren_liq', style: 'skeptic', color: '#EF4444' },
  { id: 'bot_arjun', username: 'arjun_perp', style: 'veteran', color: '#84CC16' },
  { id: 'bot_lena', username: 'lena_charts', style: 'cautious', color: '#D946EF' },
  { id: 'bot_remi', username: 'remi_tape', style: 'newbie', color: '#0EA5E9' },
  { id: 'bot_omar', username: 'omar_bids', style: 'skeptic', color: '#EAB308' },
];

export const TOPIC_LINES = {
  greetings: [
    'gm desk, watching {COIN} right around {PRICE} today',
    'morning everyone, liquidity looking decent on {COIN}',
    'just opened charts, {COIN} holding steady near {PRICE}',
    'gm fam, ready for london/ny overlap on {COIN}',
    'hey desk, anyone catching this {COIN} range?',
    'back at the screen, {COIN} spread looks tight today',
    'yo guys whats the plan on {COIN} around {PRICE}?',
    'morning all, staying patient until {COIN} shows volume',
  ],
  activeReplies: [
    'active 🔥',
    'active 100%',
    'activeee',
    'active watching charts',
    'yes active',
    'Active!',
    'Active sir',
    'locked in and active',
    'active',
    'present & active',
    'here and active 🔥',
    'active, waiting on next call',
    '100% active on the charts',
    'active!! ready for london/ny',
    'yessir active',
    'active and watching {COIN}',
    'locked in right now, active',
    'active fam',
  ],
  priceTalk: [
    '{COIN} absorbing bids cleanly near {PRICE}, watching the 15m close',
    'ngl {COIN} orderbook looks stacked right below {PRICE}',
    'waiting for a clean sweep before sizing up on {COIN}',
    'volume building slowly on {COIN}, buyers stepping in on dips',
    'not chasing {COIN} here at {PRICE}, waiting for confirmation',
    'funding feels balanced on {COIN}, could push if {PRICE} holds',
    'trimmed half my scalp on {COIN}, letting the rest ride with stop at entry',
    'key intraday vwap holding on {COIN} so far',
    'if {COIN} reclaims this level with volume im adding',
    'choppy 5m candles on {COIN}, keeping leverage modest ngl',
    'fr that liquidity wick on {COIN} shook out early longs',
    'clean higher low forming on {COIN} 15m',
    'staying patient today, waiting for admin next signal before sizing up',
    'honestly loving how calm the {COIN} desk is today',
  ],
  reactions: [
    'solid execution',
    'clean entry fr',
    'in with small size, tight stop',
    'locked in partial tp, stress free now',
    'nice call, watching the next reaction zone',
    'same here, waiting for tp1 first',
    'appreciate the levels',
    'respect the risk management on that one',
  ],
  signalReactions: [
    'in on {COIN}, stop set',
    'entered right near {PRICE}, let it play out',
    'watching tp1 closely on this {COIN} setup',
    'scaled in half size, adding if it dips slightly',
    'clean rr on that {COIN} level',
    'in! thanks for the {COIN} setup',
  ],
  welcomeLines: [
    'welcome to the desk @{USER}, glad to have you here',
    'hey @{USER}, check the pinned rules when you get a sec, welcome!',
    'welcome @{USER}, feel free to ask questions about {COIN} levels',
    'gm @{USER}, welcome in',
    'welcome @{USER} 🙌 good timing, setups have been clean today',
    'yo @{USER} welcome aboard! locked in for the next {COIN} move',
    'glad you joined us @{USER}, stay disciplined on entries!',
    'welcome in @{USER}, best desk on here fr',
  ],
};

function randomThousandsAmount(min = 10_200, max = 29_800): string {
  const val = min + Math.floor(Math.random() * (max - min));
  return val.toLocaleString('en-US');
}

export function buildCongratsReplyPool(coin: string): Array<{ persona: BotPersona; text: string }> {
  const byHandle = new Map(BOT_PERSONAS.map((b) => [b.username, b]));
  const pickPersona = (handle: string, idx: number): BotPersona =>
    byHandle.get(handle) || BOT_PERSONAS[idx % BOT_PERSONAS.length];

  const entries: Array<{ handle: string; text: string }> = [
    { handle: 'velo_desk70', text: `made $${randomThousandsAmount(10500, 16500)} off that signal!! thank you admin 🙌` },
    { handle: 'evang444', text: `just closed +$${randomThousandsAmount(13000, 21000)} profit on that call 🔥` },
    { handle: 'nova_scalp78', text: `+$${randomThousandsAmount(18000, 27000)} secured!! wildest desk ever` },
    { handle: 'toppip', text: `took the signal late and still hit $${randomThousandsAmount(15000, 26500)} gain` },
    { handle: 'kaito_tape', text: `$${randomThousandsAmount(17000, 26000)} profit locked in, appreciate the accuracy` },
    { handle: 'sol_flow69', text: `hit +$${randomThousandsAmount(19000, 28500)} on that one!! best desk hands down` },
    { handle: 'onyx_fx144', text: `+$${randomThousandsAmount(14000, 22000)} settled cleanly, thank you!!` },
    { handle: 'never0000', text: `made $${randomThousandsAmount(10800, 15900)} off that signal!! thank you admin 🙌` },
    { handle: 'elvy', text: `just closed +$${randomThousandsAmount(10400, 17800)} profit on that call 🔥` },
    { handle: 'zara_zk', text: `+$${randomThousandsAmount(18500, 25500)} secured!! wildest desk ever` },
    { handle: 'kenji_quant', text: `took the signal late and still hit $${randomThousandsAmount(11800, 18500)} gain` },
    { handle: 'ridge_labs123', text: `$${randomThousandsAmount(15200, 23800)} profit locked in, appreciate the accuracy` },
    { handle: 'liam_breakout', text: `hit +$${randomThousandsAmount(21000, 29500)} on that one!! best desk hands down` },
    { handle: 'flux_scalp88', text: `+$${randomThousandsAmount(19500, 27800)} settled cleanly, thank you!!` },
    { handle: 'atlas_macro122', text: `closed at +$${randomThousandsAmount(14000, 21500)}!! let's keep the streak going` },
    { handle: 'lumen_cap66', text: `staying patient today, waiting for admin's next signal before committing size` },
    { handle: 'toppip', text: `honestly loving how calm the ${coin} desk is today` },
  ];

  return entries.map((e, i) => ({
    persona: pickPersona(e.handle, i),
    text: e.text,
  }));
}

export function buildProfitScreenshotCaption(profitUsd: number, coin: string): string {
  const formatted = profitUsd.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(profitUsd) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  const templates = [
    `+$${formatted} closed cleanly on ${coin} 🔥`,
    `locked in +$${formatted} profit on that ${coin} move 🙌`,
    `+$${formatted} secured on ${coin} perp!!`,
    `just booked +$${formatted} off the ${coin} setup`,
    `hit +$${formatted} profit on ${coin}, appreciate the desk!!`,
    `closed at +$${formatted} on ${coin}!! let's keep the streak going`,
  ];
  return templates[Math.floor(Math.random() * templates.length)];
}

export function formatBotLine(
  template: string,
  ctx: { coin: string; price: string; targetUser?: string }
): string {
  return template
    .replace(/\{COIN\}/g, ctx.coin)
    .replace(/\{PRICE\}/g, ctx.price)
    .replace(/\{USER\}/g, ctx.targetUser || 'trader');
}

export function pickNonRepeatingLines(
  pool: string[],
  count: number,
  recentlyUsed: Set<string>,
  ctx: { coin: string; price: string; targetUser?: string }
): string[] {
  const candidates = pool
    .map((t) => formatBotLine(t, ctx))
    .filter((line) => !recentlyUsed.has(line));
  const source = candidates.length >= count ? candidates : pool.map((t) => formatBotLine(t, ctx));
  const shuffled = [...source].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}

function encodeBase64Utf8(str: string): string {
  if (typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }
  return Buffer.from(str, 'utf8').toString('base64');
}

export function makeDefaultScreenshotDataUrl(
  title: string,
  coin: string,
  pnlDisplay: string,
  side: 'LONG' | 'SHORT' = 'LONG',
  leverage = 25,
  roiDisplay = '+214.6%'
): string {
  const safeTitle = title.replace(/[<>&"']/g, '');
  const safeCoin = coin.replace(/[<>&"']/g, '');
  const safePnl = pnlDisplay.replace(/[<>&"']/g, '');
  const safeRoi = roiDisplay.replace(/[<>&"']/g, '');
  const badgeColor = side === 'LONG' ? '#22C55E' : '#EF4444';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <rect width="640" height="360" rx="20" fill="#0B0B0F"/>
  <rect x="18" y="18" width="604" height="324" rx="18" fill="#14141B" stroke="#262638" stroke-width="2"/>
  <text x="44" y="64" fill="#AB9FF2" font-family="sans-serif" font-size="18" font-weight="700">PhantomTradex Verified PnL</text>
  <rect x="476" y="42" width="116" height="30" rx="8" fill="${badgeColor}" fill-opacity="0.16"/>
  <text x="534" y="62" text-anchor="middle" fill="${badgeColor}" font-family="monospace" font-size="14" font-weight="700">${side} ${leverage}x</text>
  <text x="44" y="108" fill="#FFFFFF" font-family="sans-serif" font-size="28" font-weight="800">${safeCoin}/USDT Perpetual</text>
  <text x="44" y="178" fill="#22C55E" font-family="monospace" font-size="54" font-weight="800">${safePnl}</text>
  <text x="44" y="216" fill="#4ADE80" font-family="monospace" font-size="20" font-weight="700">ROI ${safeRoi}</text>
  <text x="44" y="248" fill="#94A3B8" font-family="sans-serif" font-size="16">${safeTitle}</text>
  <path d="M44 310 L132 288 L210 295 L298 258 L392 266 L498 214 L592 192" fill="none" stroke="#22C55E" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
  return `data:image/svg+xml;base64,${encodeBase64Utf8(svg)}`;
}
