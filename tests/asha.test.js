const request = require('supertest');
const axios = require('axios');
const express = require('express');
const ashaRoutes = require('../routes/asha');

const app = express();
app.use(express.json());
app.use('/api/asha', ashaRoutes);

jest.mock('axios');

describe('POST /api/asha/chat', () => {
  const originalApiKey = process.env.GEMINI_API_KEY;

  afterAll(() => {
    if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalApiKey;
  });

  it('returns a reply when messages provided', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    axios.post.mockResolvedValue({
      data: { candidates: [{ content: { parts: [{ text: 'Based on your symptoms, rest and hydrate.' }] } }] },
    });

    const res = await request(app)
      .post('/api/asha/chat')
      .send({ messages: [{ role: 'user', content: 'I have a headache and fever' }] })
      .set('Accept', 'application/json');

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('reply');
    expect(res.body.reply).toContain('Based on your symptoms');
  });

  it('returns 400 for missing messages', async () => {
    const res = await request(app)
      .post('/api/asha/chat')
      .send({})
      .set('Accept', 'application/json');

    expect(res.status).toBe(400);
  });
});
