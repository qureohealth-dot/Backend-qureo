# Asha — Health Assistant (backend)

Endpoints:

- POST /api/asha/chat
  - Body: { messages: [{ role: 'user'|'assistant'|'system', content: string }], userProfile?: { id, name, age, gender } }
  - Returns: { reply: string, raw?: object }

Quick start (backend folder):

1. Install deps

```bash
npm install
```

2. Create a Google AI Studio API key and set these backend-only values in `.env`:

```env
GEMINI_API_KEY=your_google_ai_studio_key
GEMINI_MODEL=gemini-2.5-flash
```

Keep the key on the server. Do not add it to frontend environment variables or commit it to source control. The backend uses the configured Gemini model for chat, image analysis, and health insights.

3. Run server

```bash
npm start
```

Run tests:

```bash
npm test
```

Notes:
- The route uses a system prompt to enforce medical safety and adds a short disclaimer to responses.
- Logging is appended to `backend/logs/asha.log` for basic debugging. Avoid logging sensitive PII in production.
- For streaming responses, further work is required (server-sent events / websockets)."}]}]