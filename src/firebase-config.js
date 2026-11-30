// Firebase web config (Firebase Console → Project settings → Your apps → Web app).
// These values identify the project; they are not secrets. App Check is what protects the AI calls.
export const firebaseConfig = {
  apiKey: 'AIzaSyDYuw-yK2kdjzt-dAbiKTp4a4HN430CsNo',
  authDomain: 'safe-space-cde0f.firebaseapp.com',
  projectId: 'safe-space-cde0f',
  storageBucket: 'safe-space-cde0f.firebasestorage.app',
  messagingSenderId: '516704859645',
  appId: '1:516704859645:web:4e79ffb971aac3b0c9d594'
};

// App Check: the reCAPTCHA v3 site key registered for this app (Firebase Console → App Check).
// During development, put a debug token in .env.development.local as VITE_APPCHECK_DEBUG_TOKEN (never commit it).
export const recaptchaSiteKey = '6LdIrDouAAAAAM-c8naKNOXotVwDJXPoMSusR6dN';
