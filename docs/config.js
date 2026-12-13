// =============================================================
//  CONFIGURACIÓN DE SECRETARIA
//  Rellena estos datos siguiendo el MANUAL (Paso 2).
//  Estos datos NO son secretos: es normal que estén en la web.
// =============================================================
self.SECRETARIA_CONFIG = {

// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
// TODO: Add SDKs for Firebase products that you want to use
// https://firebase.google.com/docs/web/setup#available-libraries

// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyAYgf4hp8xOHNnMeeGq283_pMuQjKj7cLk",
  authDomain: "secretaria-45807.firebaseapp.com",
  projectId: "secretaria-45807",
  storageBucket: "secretaria-45807.firebasestorage.app",
  messagingSenderId: "850864413686",
  appId: "1:850864413686:web:f1acdb22dba829e88145d7"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);


  // 2) Firebase → Configuración del proyecto → Cloud Messaging → Certificados web push → "Par de claves"
  vapidKey: "BDbzhFys6nM7esa-UnFBq0cuEHxraiu2kOXgXX9dR9utH0AWGYQY0lvzcTX4jddipQFoBxiPTAEW79cUJiZyUI0",

  // 3) URL de tu Worker de Cloudflare (Paso 4), sin barra al final
  workerUrl: "https://secretaria-avisos.TU-SUBDOMINIO.workers.dev"
};
