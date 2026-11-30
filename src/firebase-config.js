// Firebase web config (Firebase Console → Project settings → Your apps → Web app).
// These values identify the project; they are not secrets. App Check is what protects the AI calls.
// Leave firebaseConfig as null to run with the offline (scripted) characters.
export const firebaseConfig = null;

// App Check: the reCAPTCHA v3 site key registered for this app (Firebase Console → App Check).
// During development, put a debug token in .env.local as VITE_APPCHECK_DEBUG_TOKEN (never commit it).
export const recaptchaSiteKey = '';
