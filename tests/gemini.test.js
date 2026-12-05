const axios = require('axios');
const { generateContent } = require('../lib/gemini');

jest.mock('axios');

describe('Gemini adapter', () => {
  const originalApiKey = process.env.GEMINI_API_KEY;

  beforeEach(() => {
    process.env.GEMINI_API_KEY = 'test-key';
    axios.post.mockResolvedValue({
      data: {
        modelVersion: 'gemini-2.5-flash',
        candidates: [{ content: { parts: [{ text: 'Gemini reply' }] } }],
      },
    });
  });

  afterAll(() => {
    if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalApiKey;
  });

  it('maps roles and inline images to Gemini and returns generated text', async () => {
    const result = await generateContent({
      messages: [
        { role: 'system', content: 'Be concise.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this.' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,aW1hZ2U=' } },
          ],
        },
        { role: 'assistant', content: 'Prior response.' },
      ],
      temperature: 0.2,
      responseMimeType: 'application/json',
    });

    expect(result.text).toBe('Gemini reply');
    expect(axios.post).toHaveBeenCalledWith(
      expect.stringContaining('/models/gemini-2.5-flash:generateContent'),
      expect.objectContaining({
        systemInstruction: { parts: [{ text: 'Be concise.' }] },
        contents: [
          {
            role: 'user',
            parts: [
              { text: 'Describe this.' },
              { inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } },
            ],
          },
          { role: 'model', parts: [{ text: 'Prior response.' }] },
        ],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }),
      expect.objectContaining({ headers: expect.objectContaining({ 'x-goog-api-key': 'test-key' }) }),
    );
  });
});