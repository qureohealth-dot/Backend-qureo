const axios = require('axios');

const DEFAULT_MODEL = 'gemini-2.5-flash';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

async function imagePart(url) {
  const dataUrlMatch = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/.exec(url);
  if (dataUrlMatch) {
    return { inlineData: { mimeType: dataUrlMatch[1], data: dataUrlMatch[2] } };
  }

  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== 'res.cloudinary.com') {
    throw new Error('Gemini image input must be a data URL or a Cloudinary image URL.');
  }

  const response = await axios.get(parsedUrl.href, {
    responseType: 'arraybuffer',
    timeout: 10000,
    maxContentLength: MAX_IMAGE_BYTES,
  });
  const mimeType = response.headers['content-type']?.split(';')[0];
  if (!mimeType?.startsWith('image/') || response.data.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('Cloudinary returned an unsupported image.');
  }

  return {
    inlineData: {
      mimeType,
      data: Buffer.from(response.data).toString('base64'),
    },
  };
}

async function toGeminiRequest(messages) {
  const systemMessages = [];
  const contents = [];

  for (const message of messages) {
    if (message.role === 'system') {
      systemMessages.push(message.content);
      continue;
    }

    const parts = [];
    if (typeof message.content === 'string') {
      parts.push({ text: message.content });
    } else if (Array.isArray(message.content)) {
      for (const item of message.content) {
        if (item.type === 'text') parts.push({ text: item.text || '' });
        if (item.type === 'image_url') {
          parts.push(await imagePart(item.image_url?.url || ''));
        }
      }
    }

    if (message.imageUrl) parts.push(await imagePart(message.imageUrl));
    if (parts.length) {
      contents.push({ role: message.role === 'assistant' ? 'model' : 'user', parts });
    }
  }

  return {
    ...(systemMessages.length ? { systemInstruction: { parts: [{ text: systemMessages.join('\n\n') }] } } : {}),
    contents,
  };
}

async function generateContent({
  messages,
  model = process.env.GEMINI_MODEL || DEFAULT_MODEL,
  temperature,
  maxOutputTokens,
  responseMimeType,
}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured.');
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) throw new Error('Invalid Gemini model name.');

  const request = await toGeminiRequest(messages);
  if (temperature !== undefined || maxOutputTokens !== undefined || responseMimeType) {
    request.generationConfig = {
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(responseMimeType ? { responseMimeType } : {}),
    };
  }

  const response = await axios.post(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    request,
    {
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      timeout: 30000,
    },
  );
  const data = response.data;
  const text = data?.candidates?.[0]?.content?.parts
    ?.map((part) => part.text || '')
    .join('') || '';

  return { text, data };
}

module.exports = { generateContent, toGeminiRequest };