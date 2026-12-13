# Secretaria ✦

App personal para ordenar la jornada laboral: tareas por bloque horario, reuniones, colación, avisos en el iPhone e IA para armar el día.

**Empieza por `MANUAL.html`**: tiene todos los pasos, de cero a tenerla instalada.

| Carpeta / archivo | Qué es |
|---|---|
| `docs/` | La app web (se publica con GitHub Pages desde `/docs`) |
| `docs/config.js` | Tus datos de Firebase y del Worker: el único archivo que editas |
| `worker/worker.js` | Cloudflare Worker: avisos cada minuto + IA (Gemini gratis o Claude) |
| `firestore.rules` | Reglas de seguridad de Firestore |
| `ios/` | Código nativo de la Live Activity (opcional, requiere Mac) |

> Nunca subas a este repo el JSON de la cuenta de servicio de Firebase.
