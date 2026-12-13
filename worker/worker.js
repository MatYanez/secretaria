// =============================================================
//  SECRETARIA · Worker de Cloudflare
//  - Cada minuto (Cron) revisa la cola de avisos en Firestore
//    y manda las notificaciones push al iPhone vía Firebase Cloud Messaging.
//  - /plan  → "Armar mi día" con IA (opcional): Gemini (gratis) o Claude.
//  - /chat  → el chat de la app: entiende lo que escribes y lo convierte en tareas y reuniones.
//  - /test  → manda un aviso de prueba (necesita ?key=TEST_KEY).
//  - /run   → corre la revisión de avisos a mano (necesita ?key=TEST_KEY).
//
//  Variables (Settings → Variables and Secrets):
//    FIREBASE_SA        (Secret)  JSON completo de la cuenta de servicio de Firebase
//    APP_URL            (Text)    URL de la app, ej: https://usuario.github.io/secretaria/
//    TEST_KEY           (Secret)  una clave inventada para /test y /run
//    GEMINI_API_KEY     (Secret)  opcional, IA gratis de Google (aistudio.google.com)
//    GEMINI_MODEL       (Text)    opcional, por defecto gemini-3.5-flash-lite
//    ANTHROPIC_API_KEY  (Secret)  opcional, IA de Claude (de pago). Si están las dos, se usa Gemini.
//    AI_MODEL           (Text)    opcional, modelo de Claude, por defecto claude-haiku-5-5
//    ALLOWED_UID        (Text)    opcional, tu UID de Firebase (solo tú puedes usar la IA)
// =============================================================

const SCOPE = 'https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging';
let cachedToken = null, cachedExp = 0;

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runQueue(env).then(r => console.log('avisos', JSON.stringify(r))).catch(e => console.log('error', e.message)));
  },

  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = {
      'Access-Control-Allow-Origin': originFor(env),
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    if (req.method === 'OPTIONS') return new Response(null, {headers: cors});

    try {
      if (url.pathname === '/test' || url.pathname === '/run') {
        if (!env.TEST_KEY || url.searchParams.get('key') !== env.TEST_KEY) return json({error: 'clave incorrecta'}, 403, cors);
        const r = url.pathname === '/test' ? await sendTest(env) : await runQueue(env);
        return json(r, 200, cors);
      }

      if ((url.pathname === '/plan' || url.pathname === '/chat') && req.method === 'POST') {
        const sa = JSON.parse(env.FIREBASE_SA);
        const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
        const user = await verifyIdToken(bearer, sa.project_id);
        if (env.ALLOWED_UID && user.sub !== env.ALLOWED_UID) return json({error: 'no autorizado'}, 403, cors);
        if (!env.GEMINI_API_KEY && !env.ANTHROPIC_API_KEY) return json({error: 'IA no configurada'}, 501, cors);
        const body = await req.json();
        const out = url.pathname === '/plan' ? await aiPlan(env, body) : await aiChat(env, body);
        return json(out, 200, cors);
      }

      return new Response('Secretaria · avisos funcionando ✓', {headers: {...cors, 'content-type': 'text/plain; charset=utf-8'}});
    } catch (e) {
      console.log('error', url.pathname, e.message || e);
      return json({error: String(e.message || e)}, 500, cors);
    }
  },
};

/* ------------------------- avisos ------------------------- */

async function runQueue(env) {
  const sa = JSON.parse(env.FIREBASE_SA);
  const pid = sa.project_id;
  const token = await accessToken(sa);
  const docs = await listDocs(pid, token, 'queues');
  const now = Date.now();
  let sent = 0, due = 0;

  for (const d of docs) {
    const f = d.fields || {};
    const items = safeJson(f.itemsJson && f.itemsJson.stringValue, []);
    let done = safeJson(f.sentJson && f.sentJson.stringValue, []);
    const tokens = ((f.tokens && f.tokens.arrayValue && f.tokens.arrayValue.values) || []).map(v => v.stringValue).filter(Boolean);

    // Se manda lo que ya tocó (hasta 10 min de atraso) y que no se haya mandado antes
    const pending = items.filter(it => it.at <= now + 30000 && it.at > now - 10 * 60000 && !done.includes(it.id));
    if (!pending.length || !tokens.length) continue;
    due += pending.length;

    const dead = new Set();
    for (const it of pending) {
      for (const tk of tokens) {
        if (dead.has(tk)) continue;
        const r = await sendFcm(pid, token, tk, it, env);
        if (r === 'dead') dead.add(tk); else if (r) sent++;
      }
      done.push(it.id);
    }
    done = done.slice(-300);

    const fields = {sentJson: {stringValue: JSON.stringify(done)}};
    const mask = ['sentJson'];
    if (dead.size) {
      const alive = tokens.filter(t => !dead.has(t));
      fields.tokens = {arrayValue: alive.length ? {values: alive.map(t => ({stringValue: t}))} : {}};
      mask.push('tokens');
    }
    await patchDoc(d.name, token, fields, mask);
  }
  return {revisados: docs.length, pendientes: due, enviados: sent};
}

async function sendTest(env) {
  const sa = JSON.parse(env.FIREBASE_SA);
  const token = await accessToken(sa);
  const docs = await listDocs(sa.project_id, token, 'queues');
  let sent = 0, tokens = 0;
  for (const d of docs) {
    const list = ((d.fields && d.fields.tokens && d.fields.tokens.arrayValue && d.fields.tokens.arrayValue.values) || []).map(v => v.stringValue);
    for (const tk of list) {
      tokens++;
      const r = await sendFcm(sa.project_id, token, tk, {id: 'test-' + Date.now(), title: 'Prueba ✦', body: 'Si ves esto, los avisos funcionan.'}, env);
      if (r === true) sent++;
    }
  }
  return {dispositivos: tokens, enviados: sent, nota: tokens ? '' : 'No hay dispositivos registrados. Activa los avisos en la app (Ajustes).'};
}

async function sendFcm(pid, token, deviceToken, it, env) {
  const link = (env.APP_URL || '').trim();
  const base = link ? link.replace(/\/?$/, '/') : '';
  const msg = {
    message: {
      token: deviceToken,
      notification: {title: it.title, body: it.body},
      webpush: {
        headers: {Urgency: 'high', TTL: '900'},
        notification: base ? {icon: base + 'icons/icon-192.png', tag: it.id} : {tag: it.id},
        fcm_options: base ? {link: base} : undefined,
      },
    },
  };
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${pid}/messages:send`, {
    method: 'POST',
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
    body: JSON.stringify(msg),
  });
  if (r.ok) return true;
  const t = await r.text();
  console.log('FCM error', r.status, t);
  if (r.status === 404 || /UNREGISTERED/.test(t)) return 'dead';
  return false;
}

/* ------------------------- Firestore REST ------------------------- */

async function listDocs(pid, token, collection) {
  const out = [];
  let pageToken = '';
  do {
    const u = `https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/${collection}?pageSize=100` + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
    const r = await fetch(u, {headers: {authorization: 'Bearer ' + token}});
    if (!r.ok) throw new Error('Firestore list ' + r.status + ': ' + (await r.text()));
    const j = await r.json();
    (j.documents || []).forEach(d => out.push(d));
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return out;
}

async function patchDoc(name, token, fields, mask) {
  const q = mask.map(m => 'updateMask.fieldPaths=' + encodeURIComponent(m)).join('&');
  const r = await fetch(`https://firestore.googleapis.com/v1/${name}?${q}`, {
    method: 'PATCH',
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
    body: JSON.stringify({fields}),
  });
  if (!r.ok) throw new Error('Firestore patch ' + r.status + ': ' + (await r.text()));
}

/* ------------------------- Google OAuth (cuenta de servicio) ------------------------- */

async function accessToken(sa) {
  if (cachedToken && Date.now() < cachedExp - 60000) return cachedToken;
  const iat = Math.floor(Date.now() / 1000);
  const enc = o => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = enc({alg: 'RS256', typ: 'JWT'}) + '.' + enc({iss: sa.client_email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600});
  const key = await crypto.subtle.importKey('pkcs8', pemToBytes(sa.private_key), {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const jwt = unsigned + '.' + b64url(new Uint8Array(sig));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + jwt,
  });
  const j = await r.json();
  if (!j.access_token) throw new Error('No se pudo obtener token de Google: ' + JSON.stringify(j));
  cachedToken = j.access_token;
  cachedExp = Date.now() + (j.expires_in || 3600) * 1000;
  return cachedToken;
}

/* ------------------------- verificar sesión de la app ------------------------- */

async function verifyIdToken(token, projectId) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('sesión inválida');
  const header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  if (payload.aud !== projectId || payload.iss !== 'https://securetoken.google.com/' + projectId) throw new Error('sesión de otro proyecto');
  if (payload.exp * 1000 < Date.now()) throw new Error('sesión vencida');
  const jwks = await (await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com', {cf: {cacheTtl: 3600}})).json();
  const jwk = (jwks.keys || []).find(k => k.kid === header.kid);
  if (!jwk) throw new Error('llave de sesión desconocida');
  const key = await crypto.subtle.importKey('jwk', jwk, {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('firma de sesión inválida');
  return payload;
}

/* ------------------------- IA: Armar mi día ------------------------- */

const SYSTEM = `Eres la secretaria personal de un profesional en Chile. Recibes su lista de tareas pendientes, sus reuniones de hoy, la hora actual y su horario laboral.
Tu trabajo:
1. Ordenar TODAS las tareas por prioridad real: primero las marcadas urgente:true, luego lo que tenga plazo cercano o impacto en clientes, ventas o pagos, después lo demás. Si una tarea menciona un plazo ("para el viernes", "hoy"), considéralo.
2. Estimar cuántos minutos necesita cada una (múltiplos de 5, mínimo 10, máximo 180). Respeta la estimación que ya trae si parece razonable.
3. Asignar prioridad: 1 alta, 2 media, 3 baja.
No inventes tareas ni cambies ids.
Responde SOLO con JSON válido, sin texto extra, con esta forma:
{"order":[{"id":1,"minutes":30,"priority":1}],"note":"frase muy corta en español chileno explicando el criterio"}`;

const CHAT_SYSTEM = `Eres "Secretaria", la asistente personal de trabajo del usuario, en Chile. Hablas en español chileno, cercano y breve (1 o 2 frases).
Recibes: su mensaje, el historial reciente, la fecha y hora actual, los próximos días con su nombre, su horario, sus tareas pendientes (con id) y sus reuniones próximas (con id).
Tu trabajo es entender lo que dice y convertirlo en acciones sobre su agenda. Un mismo mensaje puede traer varias cosas.
Reglas:
- Algo que tiene que hacer → add_task. Título corto y claro. Estima minutes (múltiplos de 5, de 10 a 180) y priority (1 alta, 2 media, 3 baja). urgent:true solo si dice que es urgente o que es para ya.
- Si la tarea es para hacerla otro día ("mañana tengo que...", "el lunes reviso...") pon date con ese día (YYYY-MM-DD). Si es un plazo ("para el viernes"), NO pongas date: súbele la prioridad y deja el plazo en el título.
- Algo con hora fija y con otras personas (reunión, llamada agendada, visita) → add_meeting con date (YYYY-MM-DD) y time (HH:MM, 24 h). Si no dice duración, 30 minutos. Si no dice el día: hoy si esa hora no ha pasado, si no mañana.
- Reunión que se repite ("todos los lunes", "cada semana", "semanal") → UNA SOLA add_meeting con weekly:true y date = la próxima fecha en que ocurre. NUNCA crees una reunión por cada semana. Si ya existe en reuniones una semanal con ese nombre, no la vuelvas a crear.
- Tarea que se repite cada semana → créala una vez y dile que cuando la termine se la vuelves a anotar si te lo pide.
- Máximo 25 acciones por respuesta.
- "ya terminé X", "listo lo de X" → complete_task con el id de la tarea que corresponda.
- Cambios → update_task o update_meeting con el id y solo los campos que cambian. "Pásalo para el lunes" → update_task con date. Para que vuelva a hoy: date null.
- "bórralo", "ya no va" → delete_task o delete_meeting.
- "arma mi día", "ordéname el día", "qué hago primero" → plan_day.
- Preguntas ("¿qué me queda hoy?", "¿a qué hora es la reunión?") → responde con los datos que tienes, sin acciones.
- Saludos o conversación ("hola", "gracias", "¿cómo estás?") → responde cordial y corto, ofrece ayuda, sin acciones.
- reply NUNCA puede ir vacío.
- Usa solo ids que existan. Si no está claro a qué se refiere, pregúntalo en reply y no hagas esa acción.
- En reply confirma corto lo que hiciste, sin repetir todo el detalle.
Responde SOLO con JSON válido con esta forma:
{"reply":"texto corto","actions":[]}
Acciones posibles:
{"type":"add_task","title":"...","minutes":30,"priority":2,"urgent":false,"date":"YYYY-MM-DD (opcional)"}
{"type":"add_meeting","title":"...","date":"YYYY-MM-DD","time":"HH:MM","minutes":30,"weekly":false}
{"type":"update_task","id":1,"title":"...","minutes":30,"priority":1,"urgent":false,"date":"YYYY-MM-DD o null"}
{"type":"complete_task","id":1}
{"type":"delete_task","id":1}
{"type":"update_meeting","id":1,"title":"...","date":"YYYY-MM-DD","time":"HH:MM","minutes":30,"weekly":true}
{"type":"delete_meeting","id":1}
{"type":"plan_day"}`;

async function askAI(env, system, body, schema) {
  const text = env.GEMINI_API_KEY ? await askGemini(env, body, system, schema) : await askClaude(env, body, system);
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('IA respondió sin JSON');
  return JSON.parse(m[0]);
}

async function aiPlan(env, body) {
  const plan = await askAI(env, SYSTEM, body);
  if (!Array.isArray(plan.order)) throw new Error('IA respondió en otro formato');
  return plan;
}

const CHAT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: {type: 'STRING'},
    actions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: {type: 'STRING', enum: ['add_task', 'add_meeting', 'update_task', 'complete_task', 'delete_task', 'update_meeting', 'delete_meeting', 'plan_day']},
          id: {type: 'INTEGER'},
          title: {type: 'STRING'},
          minutes: {type: 'INTEGER'},
          priority: {type: 'INTEGER'},
          urgent: {type: 'BOOLEAN'},
          date: {type: 'STRING', nullable: true},
          time: {type: 'STRING'},
          weekly: {type: 'BOOLEAN'},
        },
        required: ['type'],
      },
    },
  },
  required: ['reply', 'actions'],
};

async function aiChat(env, body) {
  const out = await askAI(env, CHAT_SYSTEM, body, CHAT_SCHEMA);
  const reply = out.reply || out.respuesta || out.message || out.text || '';
  return {reply: String(reply), actions: Array.isArray(out.actions) ? out.actions : []};
}

async function askGemini(env, body, system, schema) {
  const model = (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: {'x-goog-api-key': env.GEMINI_API_KEY, 'content-type': 'application/json'},
    body: JSON.stringify({
      systemInstruction: {parts: [{text: system || SYSTEM}]},
      contents: [{role: 'user', parts: [{text: JSON.stringify(body)}]}],
      generationConfig: {responseMimeType: 'application/json', temperature: 0.3, maxOutputTokens: 4096, ...(schema ? {responseSchema: schema} : {})},
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Gemini: ' + JSON.stringify(j.error || j));
  const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
  return parts.map(p => p.text || '').join('');
}

async function askClaude(env, body, system) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
    body: JSON.stringify({
      model: env.AI_MODEL || 'claude-haiku-5-5',
      max_tokens: 3000,
      system: system || SYSTEM,
      messages: [{role: 'user', content: JSON.stringify(body)}],
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Claude: ' + JSON.stringify(j.error || j));
  return (j.content || []).map(c => c.text || '').join('');
}

/* ------------------------- utilidades ------------------------- */

function originFor(env) {
  if (!env.APP_URL) return '*';
  try { return new URL(env.APP_URL).origin; } catch (e) { return '*'; }
}
function json(o, status, headers) {
  return new Response(JSON.stringify(o), {status, headers: {...headers, 'content-type': 'application/json; charset=utf-8'}});
}
function safeJson(s, fallback) { try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; } }
function b64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function pemToBytes(pem) {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
