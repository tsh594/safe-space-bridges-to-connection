# Safe Space: Bridges to Connection

A calm 3D space in the browser where people who find conversations hard can rehearse them safely: talking to a
therapist, reaching out to a lonely student (Sami), or standing up to a dismissive peer (Leo), with a Tone Coach that
gives gentle feedback. Nothing is at stake, so you can try again until it feels natural.

## Inspiration

Modern life is increasingly connected digitally, yet millions of people experience profound social isolation and social anxiety. For shy or anxious individuals, stepping into high-stakes social interactions, such as job interviews, networking events, or difficult conversations, can feel overwhelming.

I wanted to build a low-pressure, empathetic bridge: a secure, judgment-free space where users can practice being human, build confidence, and master interpersonal skills at their own pace.

## How it uses Firebase AI Logic (hybrid inference)

All character dialogue and coaching runs through **Firebase AI Logic** in [`src/ai.js`](src/ai.js):

- `getAI(app, { backend: new GoogleAIBackend() })` with **App Check** (reCAPTCHA v3; debug token in development).
- Conversation turns and coaching use `InferenceMode.PREFER_ON_DEVICE`, so **Gemini Nano runs locally in Chrome**:
  what you rehearse stays on your device, and replies work offline once the model is downloaded.
- When Nano isn't available, the same call falls back to the cloud Gemini model; the Tone Coach uses
  `PREFER_IN_CLOUD`. Cloud use is unlocked by an access code in the link (`?code=...`, given to judges); everyone
  else runs `ONLY_ON_DEVICE`, so public traffic never spends the project's cloud quota.
- Character replies come back as structured JSON (a response schema on both cloud and on-device), which drives each
  character's mood, comfort level and reply options in the scene.

Without a Firebase config the app still runs with scripted characters, so the experience never breaks.

## Setup

1. Put your Firebase web config and reCAPTCHA v3 site key in `src/firebase-config.js` (public values, not secrets).
2. For local development, create `.env.development.local` with `VITE_APPCHECK_DEBUG_TOKEN=<your App Check debug token>`
   (git-ignored; never commit it).
3. For on-device inference, use Chrome with the built-in Prompt API / Gemini Nano enabled.

Licensed under the MIT License (see `LICENSE`).

## Run locally

```
npm install
npm run dev
```

Then open the printed local address in Chrome.

## Build

```
npm run build
```

The `dist/` folder is a static site (Vercel settings are in `vercel.json`).
