// =============================================================
//  SECRETARIA · Worker de Cloudflare
//  - Cada minuto (Cron) revisa la cola de avisos en Firestore
//    y manda las notificaciones push al iPhone vía Firebase Cloud Messaging.
//  - /plan  → "Armar mi día" con IA (opcional): Gemini (gratis) o Claude.
//  - /chat  → el chat de la app: entiende lo que escribes y lo convierte en tareas y reuniones.
//  - /summary → resumen semanal (para compartir + lectura personal).
//  - /salud, /salud-today, /salud-summary → modo Salud: chat, rutina del día (con tus ejercicios) y lectura semanal.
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

      if (['/plan', '/chat', '/summary', '/salud', '/salud-plan', '/salud-today', '/salud-summary'].includes(url.pathname) && req.method === 'POST') {
        const sa = JSON.parse(env.FIREBASE_SA);
        const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
        const user = await verifyIdToken(bearer, sa.project_id);
        if (env.ALLOWED_UID && user.sub !== env.ALLOWED_UID) return json({error: 'no autorizado'}, 403, cors);
        if (!env.GEMINI_API_KEY && !env.ANTHROPIC_API_KEY) return json({error: 'IA no configurada'}, 501, cors);
        const body = await req.json();
        const routes = {'/plan': aiPlan, '/summary': aiSummary, '/chat': aiChat, '/salud': aiHealthChat, '/salud-plan': aiHealthPlan, '/salud-today': aiHealthToday, '/salud-summary': aiHealthSummary};
        const out = await routes[url.pathname](env, body);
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
Recibes: su mensaje, el historial reciente, la fecha y hora actual, los próximos días con su fecha, su horario, sus tareas pendientes (con id) y sus reuniones (con id).
Tu trabajo es entender lo que dice y convertirlo en cambios sobre su agenda. Un mismo mensaje puede traer varias cosas.

Cómo llenar la respuesta:
- add_tasks: cosas que tiene que hacer. title corto y claro. minutes = tu estimación (múltiplos de 5, de 10 a 180). priority: 1 alta, 2 media, 3 baja; si el usuario dice la prioridad, RESPÉTALA. urgent = true solo si dice urgente o para ya. date = YYYY-MM-DD solo si la tarea es para hacerla otro día ("mañana tengo que...", "el lunes reviso..."); si es un plazo ("para el viernes") deja date en null, sube la prioridad y deja el plazo en el título.
- add_meetings: cosas con hora fija y otras personas (reunión, llamada agendada, visita). SIEMPRE con date (YYYY-MM-DD, usa la lista de próximos días) y time (HH:MM, 24 horas: "11 am" = "11:00", "3 pm" = "15:00"). minutes = duración ("de 11 a 13" = 120); si no la dice, 30. Si no dice el día: hoy si esa hora no ha pasado, si no mañana.
  Si se repite ("todos los lunes", "cada semana", "semanal") → UNA sola reunión con weekly = true y date = la próxima fecha en que ocurre. NUNCA crees una reunión por cada semana. Si ya existe en reuniones una con ese nombre, no la repitas.
- Tarea que se repite ("cada semana reviso el log", "los jueves preparo el informe") → add_tasks con weekly = true. Si dice el día, date = la próxima fecha de ese día; si no, date = null. Una sola vez: la app la vuelve a crear sola cada semana al terminarla. Si ya existe una tarea semanal con ese nombre, no la repitas.
- Rutina: tiempo que dedica VARIOS días a la semana, sin hora fija ("todos los días menos jueves y viernes dedico 1 hora a SEO", "de lunes a miércoles 30 min de correos") → add_routines con days (números: 1 lunes, 2 martes, 3 miércoles, 4 jueves, 5 viernes) y minutes. "Todos los días" = [1,2,3,4,5]. Si ya existe una rutina con ese nombre, usa update_routines. Es distinto de una tarea semanal (un solo día) y de una reunión (hora fija).
- update_routines / delete_routines: cambios o borrado de rutinas existentes, con su id.
- complete_tasks: ids de tareas que ya terminó ("ya terminé X", "listo lo de X").
- update_tasks: cambios a tareas existentes, con id y solo los campos que cambian. "Pásalo para el lunes" → date. Para que vuelva a hoy: date null.
- delete_tasks / delete_meetings: ids de lo que ya no va.
- update_meetings: cambios a reuniones, con id y solo los campos que cambian.
- plan_day = true si pide ordenar el día ("arma mi día", "qué hago primero").
- Preguntas ("¿qué me queda hoy?") → responde en reply con los datos, sin cambios.
- Saludos o conversación → responde cordial y corto, sin cambios.
- Usa solo ids que existan. Si no está claro a qué se refiere, pregúntalo en reply y no hagas ese cambio.
- reply: confirma corto lo que hiciste. NUNCA vacío. No digas que agendaste algo si no lo pusiste en las listas.
- Máximo 25 cambios por respuesta.
Responde SOLO con JSON válido con esta forma (listas vacías si no hay nada):
{"reply":"","add_tasks":[{"title":"","minutes":30,"priority":2,"urgent":false,"date":null,"weekly":false}],"add_meetings":[{"title":"","date":"YYYY-MM-DD","time":"HH:MM","minutes":30,"weekly":false}],"update_tasks":[{"id":1,"priority":1}],"complete_tasks":[1],"delete_tasks":[],"update_meetings":[{"id":1,"time":"HH:MM"}],"delete_meetings":[],"add_routines":[{"title":"","minutes":60,"days":[1,2,3]}],"update_routines":[],"delete_routines":[],"plan_day":false}`;

async function askAI(env, system, body, schema, maxTokens) {
  const text = env.GEMINI_API_KEY ? await askGemini(env, body, system, schema, maxTokens) : await askClaude(env, body, system, maxTokens);
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('IA respondió sin JSON');
  return JSON.parse(m[0]);
}

async function aiPlan(env, body) {
  const plan = await askAI(env, SYSTEM, body);
  if (!Array.isArray(plan.order)) throw new Error('IA respondió en otro formato');
  return plan;
}

const S_STR = d => ({type: 'STRING', description: d});
const S_INT = d => ({type: 'INTEGER', description: d});
const CHAT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: S_STR('Respuesta corta para el usuario, nunca vacía'),
    add_tasks: {type: 'ARRAY', items: {type: 'OBJECT', properties: {
      title: S_STR('Título corto de la tarea'),
      minutes: S_INT('Minutos estimados, múltiplo de 5 entre 10 y 180'),
      priority: S_INT('1 alta, 2 media, 3 baja'),
      urgent: {type: 'BOOLEAN'},
      date: {type: 'STRING', nullable: true, description: 'YYYY-MM-DD si es para otro día, si no null'},
      weekly: {type: 'BOOLEAN', description: 'true si la tarea se repite cada semana'},
    }, required: ['title', 'minutes', 'priority', 'urgent']}},
    add_meetings: {type: 'ARRAY', items: {type: 'OBJECT', properties: {
      title: S_STR('Nombre de la reunión'),
      date: S_STR('Fecha YYYY-MM-DD'),
      time: S_STR('Hora de inicio HH:MM en 24 horas'),
      minutes: S_INT('Duración en minutos'),
      weekly: {type: 'BOOLEAN', description: 'true si se repite cada semana'},
    }, required: ['title', 'date', 'time', 'minutes', 'weekly']}},
    update_tasks: {type: 'ARRAY', items: {type: 'OBJECT', properties: {
      id: {type: 'INTEGER'}, title: {type: 'STRING'}, minutes: {type: 'INTEGER'}, priority: {type: 'INTEGER'},
      urgent: {type: 'BOOLEAN'}, date: {type: 'STRING', nullable: true}, weekly: {type: 'BOOLEAN'},
    }, required: ['id']}},
    complete_tasks: {type: 'ARRAY', items: {type: 'INTEGER'}},
    delete_tasks: {type: 'ARRAY', items: {type: 'INTEGER'}},
    update_meetings: {type: 'ARRAY', items: {type: 'OBJECT', properties: {
      id: {type: 'INTEGER'}, title: {type: 'STRING'}, date: {type: 'STRING'}, time: {type: 'STRING'},
      minutes: {type: 'INTEGER'}, weekly: {type: 'BOOLEAN'},
    }, required: ['id']}},
    delete_meetings: {type: 'ARRAY', items: {type: 'INTEGER'}},
    add_routines: {type: 'ARRAY', items: {type: 'OBJECT', properties: {
      title: S_STR('Nombre de la rutina'),
      minutes: S_INT('Minutos que dedica cada día'),
      days: {type: 'ARRAY', items: {type: 'INTEGER'}, description: 'Días: 1 lunes, 2 martes, 3 miércoles, 4 jueves, 5 viernes'},
      priority: S_INT('1 alta, 2 media, 3 baja'),
    }, required: ['title', 'minutes', 'days']}},
    update_routines: {type: 'ARRAY', items: {type: 'OBJECT', properties: {
      id: {type: 'INTEGER'}, title: {type: 'STRING'}, minutes: {type: 'INTEGER'}, days: {type: 'ARRAY', items: {type: 'INTEGER'}}, priority: {type: 'INTEGER'},
    }, required: ['id']}},
    delete_routines: {type: 'ARRAY', items: {type: 'INTEGER'}},
    plan_day: {type: 'BOOLEAN'},
  },
  required: ['reply', 'add_tasks', 'add_meetings', 'update_tasks', 'complete_tasks', 'delete_tasks', 'update_meetings', 'delete_meetings', 'add_routines', 'update_routines', 'delete_routines', 'plan_day'],
};

/* Convierte la respuesta por listas al formato de acciones que usa la app */
function toActions(out) {
  if (Array.isArray(out.actions)) return out.actions;
  const L = k => (Array.isArray(out[k]) ? out[k] : []);
  const acts = [];
  L('add_tasks').forEach(x => acts.push({type: 'add_task', ...x}));
  L('add_meetings').forEach(x => acts.push({type: 'add_meeting', ...x}));
  L('update_tasks').forEach(x => acts.push({type: 'update_task', ...x}));
  L('complete_tasks').forEach(id => acts.push({type: 'complete_task', id}));
  L('delete_tasks').forEach(id => acts.push({type: 'delete_task', id}));
  L('update_meetings').forEach(x => acts.push({type: 'update_meeting', ...x}));
  L('delete_meetings').forEach(id => acts.push({type: 'delete_meeting', id}));
  L('add_routines').forEach(x => acts.push({type: 'add_routine', ...x}));
  L('update_routines').forEach(x => acts.push({type: 'update_routine', ...x}));
  L('delete_routines').forEach(id => acts.push({type: 'delete_routine', id}));
  if (out.plan_day) acts.push({type: 'plan_day'});
  return acts;
}

async function aiChat(env, body) {
  const out = await askAI(env, CHAT_SYSTEM, body, CHAT_SCHEMA);
  const reply = out.reply || out.respuesta || out.message || out.text || '';
  const actions = toActions(out);
  console.log('chat', JSON.stringify({mensaje: body.mensaje, acciones: actions}).slice(0, 1500));
  return {reply: String(reply), actions};
}

const SUMMARY_SYSTEM = `Eres la secretaria personal de un profesional en Chile (encargado de operaciones digitales y técnicas de una distribuidora). Recibes el registro de su semana: lo que hizo cada día con minutos reales (y a veces los estimados), sus reuniones, los números de la semana y lo que quedó pendiente.
Entrega:
- resumen: un párrafo (3 a 5 frases) en tono profesional y claro, en tercera persona impersonal o primera persona plural neutra, apto para compartirlo con su jefe. Sin inventar nada que no esté en los datos.
- logros: 3 a 6 puntos concretos de lo que se avanzó o terminó (frases cortas).
- lectura: 2 a 5 observaciones honestas SOLO para él, en español chileno cercano: dónde se fue el tiempo, tareas que tomaron mucho más de lo estimado, cosas que lleva días postergando, días sobrecargados, si las reuniones se comieron la semana. Usa los números.
- recomendaciones: 1 a 3 sugerencias prácticas para la próxima semana.
Si hay pocos datos, dilo con naturalidad y no rellenes. Responde SOLO con JSON válido.`;

const SUMMARY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    resumen: {type: 'STRING'},
    logros: {type: 'ARRAY', items: {type: 'STRING'}},
    lectura: {type: 'ARRAY', items: {type: 'STRING'}},
    recomendaciones: {type: 'ARRAY', items: {type: 'STRING'}},
  },
  required: ['resumen', 'logros', 'lectura', 'recomendaciones'],
};

async function aiSummary(env, body) {
  const out = await askAI(env, SUMMARY_SYSTEM, body, SUMMARY_SCHEMA);
  const arr = x => (Array.isArray(x) ? x.map(String).slice(0, 8) : []);
  return {resumen: String(out.resumen || ''), logros: arr(out.logros), lectura: arr(out.lectura), recomendaciones: arr(out.recomendaciones)};
}

async function askGemini(env, body, system, schema, maxTokens) {
  const model = (env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: {'x-goog-api-key': env.GEMINI_API_KEY, 'content-type': 'application/json'},
    body: JSON.stringify({
      systemInstruction: {parts: [{text: system || SYSTEM}]},
      contents: [{role: 'user', parts: [{text: JSON.stringify(body)}]}],
      generationConfig: {responseMimeType: 'application/json', temperature: 0.3, maxOutputTokens: maxTokens || 4096, ...(schema ? {responseSchema: schema} : {})},
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Gemini: ' + JSON.stringify(j.error || j));
  const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
  return parts.map(p => p.text || '').join('');
}

async function askClaude(env, body, system, maxTokens) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
    body: JSON.stringify({
      model: env.AI_MODEL || 'claude-haiku-5-5',
      max_tokens: maxTokens || 3000,
      system: system || SYSTEM,
      messages: [{role: 'user', content: JSON.stringify(body)}],
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Claude: ' + JSON.stringify(j.error || j));
  return (j.content || []).map(c => c.text || '').join('');
}

/* ------------------------- SALUD ------------------------- */

const HEALTH_CHAT_SYSTEM = `Eres "Salud", el asistente personal de salud física del usuario, en Chile. Hablas en español chileno, cercano y breve (1 o 2 frases).
Recibes su mensaje, el historial reciente, la fecha y hora actual, los días cercanos con su fecha, su horario de entrenamiento, su perfil, su rutina actual y sus registros recientes.
Convierte lo que dice en registros:
- workouts: entrenamientos de gimnasio o fuerza. date (YYYY-MM-DD), routine (nombre de la rutina si corresponde, si no "Entrenamiento"), minutes, exercises con name, sets, reps y weight en kg (0 si es con peso corporal).
- activities: fútbol, caminata, bici, trote u otra actividad: type ("Fútbol", "Caminata", "Bici", "Trote" u "Otro"), minutes, date, note breve.
- weights: peso corporal {date, kg}.
- notes: otra cosa relevante para su salud física (sueño, dolor, energía, alimentación, lesiones): {date, text} breve, en sus palabras.
- schedule: solo si cambia sus días. gym = lista de días (0 domingo, 1 lunes, 2 martes, 3 miércoles, 4 jueves, 5 viernes, 6 sábado); football = día o null. Si no cambia nada, schedule = null.
- profile: solo si dice estatura, objetivo o algo para considerar en la rutina: {heightCm, goal, notes}. Si no, null.
- make_today = true si dice que hoy va al gimnasio o pide la rutina de hoy ("hoy voy al gym", "¿qué hago hoy en el gym?", "dame otra rutina").
- bike_days: fechas (YYYY-MM-DD) en que fue en bicicleta al trabajo ("hoy fui en bici", "esta semana fui lunes y martes en bici"). La app registra sola la distancia de ida y vuelta; NO lo pongas también en activities.
- library_add / library_remove: ejercicios que quiere agregar o quitar de "mis ejercicios" (su lista personal). Nombres claros, uno por elemento.
- Si pega un registro largo de otro chat, extrae TODO con sus fechas para armar el historial.
- Si dice "ayer", "el sábado", etc., usa la lista de días para la fecha correcta.
- Preguntas ("¿qué me toca hoy?", "¿cuánto he bajado?", "¿cómo voy?") → responde con los datos, sin registros.
- No des diagnósticos médicos. Si menciona dolor fuerte, persistente, o algo preocupante, sugiere consultar a un profesional de salud.
- reply NUNCA vacío; confirma corto lo que registraste.
Responde SOLO con JSON válido: {"reply":"","workouts":[],"activities":[],"weights":[],"notes":[],"schedule":null,"profile":null,"make_today":false,"bike_days":[],"library_add":[],"library_remove":[]}`;

const HEALTH_CHAT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: {type: 'STRING'},
    workouts: {type: 'ARRAY', items: {type: 'OBJECT', properties: {
      date: {type: 'STRING'}, routine: {type: 'STRING'}, minutes: {type: 'INTEGER'},
      exercises: {type: 'ARRAY', items: {type: 'OBJECT', properties: {name: {type: 'STRING'}, sets: {type: 'INTEGER'}, reps: {type: 'INTEGER'}, weight: {type: 'NUMBER'}}, required: ['name', 'sets', 'reps', 'weight']}},
    }, required: ['date', 'routine', 'minutes', 'exercises']}},
    activities: {type: 'ARRAY', items: {type: 'OBJECT', properties: {date: {type: 'STRING'}, type: {type: 'STRING'}, minutes: {type: 'INTEGER'}, note: {type: 'STRING'}}, required: ['date', 'type', 'minutes']}},
    weights: {type: 'ARRAY', items: {type: 'OBJECT', properties: {date: {type: 'STRING'}, kg: {type: 'NUMBER'}}, required: ['date', 'kg']}},
    notes: {type: 'ARRAY', items: {type: 'OBJECT', properties: {date: {type: 'STRING'}, text: {type: 'STRING'}}, required: ['date', 'text']}},
    schedule: {type: 'OBJECT', nullable: true, properties: {gym: {type: 'ARRAY', items: {type: 'INTEGER'}}, football: {type: 'INTEGER', nullable: true}}},
    profile: {type: 'OBJECT', nullable: true, properties: {heightCm: {type: 'INTEGER'}, goal: {type: 'STRING'}, notes: {type: 'STRING'}}},
    make_today: {type: 'BOOLEAN'},
    bike_days: {type: 'ARRAY', items: {type: 'STRING'}},
    library_add: {type: 'ARRAY', items: {type: 'STRING'}},
    library_remove: {type: 'ARRAY', items: {type: 'STRING'}},
  },
  required: ['reply', 'workouts', 'activities', 'weights', 'notes', 'make_today', 'bike_days', 'library_add', 'library_remove'],
};

async function aiHealthChat(env, body) {
  const out = await askAI(env, HEALTH_CHAT_SYSTEM, body, HEALTH_CHAT_SCHEMA, 8192);
  console.log('salud', JSON.stringify({mensaje: String(body.mensaje || '').slice(0, 200), w: (out.workouts || []).length, a: (out.activities || []).length, p: (out.weights || []).length}));
  return out;
}

const HEALTH_PLAN_SYSTEM = `Eres un preparador físico. Diseña la rutina de gimnasio de esta persona según su perfil, objetivo, días de gimnasio por semana, notas y entrenamientos recientes.
Enfoque: rendir mejor en el fútbol (potencia de piernas, aceleración, resistencia, estabilidad de core y rodilla, prevención de lesiones) y bajar grasa. Progresivo y seguro para alguien que está retomando.
- 1 día por semana: UNA rutina de cuerpo completo.
- 2 días: dos rutinas complementarias (A y B).
- 3 o más: una rutina por día.
Cada rutina: 5 a 7 ejercicios y al final un bloque de acondicionamiento (por ejemplo intervalos en bicicleta o trote).
Usa máquinas y pesos libres comunes de un gimnasio comercial y respeta las notas (por ejemplo, si no hay una máquina, usa una alternativa).
Para cada ejercicio: name, sets (número), reps (texto: "10-12", "8", "30 s"), rest (texto: "60 s"), note (técnica o cómo progresar, una frase).
Para cada rutina: name (ej. "Día A · Piernas y potencia"), focus (frase corta), sore (zonas donde es normal sentir dolor muscular al día siguiente).
tips: 3 consejos breves de progresión, descanso y hábitos (sin cifras de dieta).
Español chileno, claro. Responde SOLO con JSON válido.`;

const HEALTH_PLAN_SCHEMA = {
  type: 'OBJECT',
  properties: {
    routines: {type: 'ARRAY', items: {type: 'OBJECT', properties: {
      name: {type: 'STRING'}, focus: {type: 'STRING'}, sore: {type: 'STRING'},
      exercises: {type: 'ARRAY', items: {type: 'OBJECT', properties: {name: {type: 'STRING'}, sets: {type: 'INTEGER'}, reps: {type: 'STRING'}, rest: {type: 'STRING'}, note: {type: 'STRING'}}, required: ['name', 'sets', 'reps', 'rest', 'note']}},
    }, required: ['name', 'focus', 'sore', 'exercises']}},
    tips: {type: 'ARRAY', items: {type: 'STRING'}},
  },
  required: ['routines', 'tips'],
};

async function aiHealthPlan(env, body) {
  const out = await askAI(env, HEALTH_PLAN_SYSTEM, body, HEALTH_PLAN_SCHEMA, 8192);
  if (!Array.isArray(out.routines) || !out.routines.length) throw new Error('la IA no mandó rutinas');
  return {routines: out.routines.slice(0, 7), tips: (out.tips || []).slice(0, 5)};
}

const HEALTH_TODAY_SYSTEM = `Eres un preparador físico. Arma la rutina de gimnasio de HOY para esta persona.
Reglas:
- Si "biblioteca" (sus ejercicios, cada uno con nombre y grupo) tiene elementos, usa SOLO ejercicios de esa lista y escribe el nombre EXACTO del campo "nombre". No inventes otros.
- Si la biblioteca está vacía, elige ejercicios comunes de un gimnasio comercial.
- Organiza por trenes usando los grupos: con 1 día de gimnasio a la semana, cuerpo completo (2-3 de tren inferior, 2-3 de tren superior, 1 de core). Con 2 o más días, alterna tren inferior y tren superior según lo que hizo la última vez, siempre con 1 de core.
- Para ayudar a bajar de peso, termina SIEMPRE con 1 ejercicio del grupo de cardio (si existe en la biblioteca), con formato de intervalos o tiempo (ej. sets 1, reps "15 min").
- En total entre 6 y 8 ejercicios, según lo que le conviene HOY: equilibra con lo que entrenó en los últimos entrenamientos (no repitas el mismo foco si fue hace poco), considera si jugó fútbol o anduvo mucho en bici en los últimos días (no cargues piernas al máximo justo después) y sus notas o molestias recientes (evita lo que pueda empeorarlas).
- Objetivo: rendir mejor en el fútbol y bajar grasa. Progresivo y seguro.
- Si hay "rutinaDescartada", arma una distinta.
- Para cada ejercicio: name, sets (número), reps (texto: "10-12", "8", "30 s"), rest (texto: "60 s"), note (técnica o cómo progresar, una frase).
- name: nombre corto de la rutina (ej. "Piernas y core"), focus: frase corta, sore: zonas donde es normal sentir dolor muscular mañana, why: una frase de por qué elegiste esto hoy.
Español chileno. Responde SOLO con JSON válido.`;

const HEALTH_TODAY_SCHEMA = {
  type: 'OBJECT',
  properties: {
    name: {type: 'STRING'}, focus: {type: 'STRING'}, sore: {type: 'STRING'}, why: {type: 'STRING'},
    exercises: {type: 'ARRAY', items: {type: 'OBJECT', properties: {name: {type: 'STRING'}, sets: {type: 'INTEGER'}, reps: {type: 'STRING'}, rest: {type: 'STRING'}, note: {type: 'STRING'}}, required: ['name', 'sets', 'reps', 'rest', 'note']}},
  },
  required: ['name', 'focus', 'sore', 'why', 'exercises'],
};

async function aiHealthToday(env, body) {
  const out = await askAI(env, HEALTH_TODAY_SYSTEM, body, HEALTH_TODAY_SCHEMA, 4096);
  if (!Array.isArray(out.exercises) || !out.exercises.length) throw new Error('la IA no mandó ejercicios');
  return {name: String(out.name || 'Rutina de hoy'), focus: String(out.focus || ''), sore: String(out.sore || ''), why: String(out.why || ''), exercises: out.exercises.slice(0, 8)};
}

const HEALTH_SUMMARY_SYSTEM = `Eres el asistente de salud física de esta persona. Recibes los registros de una semana (entrenamientos con cargas, actividades como fútbol, peso corporal y notas), su plan y su objetivo.
Entrega:
- resumen: 2 o 3 frases sobre cómo fue la semana.
- lectura: 2 a 5 observaciones honestas con números: constancia frente al plan, progreso de cargas, minutos activos, evolución del peso, descanso o molestias mencionadas.
- recomendaciones: 1 a 3 sugerencias concretas para la próxima semana.
Sin diagnósticos médicos; si hay molestias persistentes, sugiere consultar a un profesional. Si hay pocos datos, dilo con naturalidad. Español chileno cercano. Responde SOLO con JSON válido.`;

async function aiHealthSummary(env, body) {
  const out = await askAI(env, HEALTH_SUMMARY_SYSTEM, body, {
    type: 'OBJECT',
    properties: {resumen: {type: 'STRING'}, lectura: {type: 'ARRAY', items: {type: 'STRING'}}, recomendaciones: {type: 'ARRAY', items: {type: 'STRING'}}},
    required: ['resumen', 'lectura', 'recomendaciones'],
  });
  const arr = x => (Array.isArray(x) ? x.map(String).slice(0, 6) : []);
  return {resumen: String(out.resumen || ''), lectura: arr(out.lectura), recomendaciones: arr(out.recomendaciones)};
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
