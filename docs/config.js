// =============================================================
//  CONFIGURACIÓN DE SECRETARIA
//  Rellena estos datos siguiendo el MANUAL (Paso 2).
//  Estos datos NO son secretos: es normal que estén en la web.
// =============================================================
self.SECRETARIA_CONFIG = {

  // 1) Pega aquí lo que te da Firebase en "Configuración del proyecto" → "Tus apps" → firebaseConfig
  firebase: {
    apiKey: "PEGAR_AQUI",
    authDomain: "PEGAR_AQUI.firebaseapp.com",
    projectId: "PEGAR_AQUI",
    storageBucket: "PEGAR_AQUI.appspot.com",
    messagingSenderId: "PEGAR_AQUI",
    appId: "PEGAR_AQUI"
  },

  // 2) Firebase → Configuración del proyecto → Cloud Messaging → Certificados web push → "Par de claves"
  vapidKey: "PEGAR_CLAVE_WEB_PUSH",

  // 3) URL de tu Worker de Cloudflare (Paso 4), sin barra al final
  workerUrl: "https://secretaria-avisos.TU-SUBDOMINIO.workers.dev"
};
