const { generateContent } = require('../lib/gemini');

function safeJsonParse(text) {
  const cleaned = text
    .replace(/```json/g, "")
    .replace(/```/g, "")
    .trim();

  return JSON.parse(cleaned);
}

const analyzePrescriptionImage = async (imageBuffer, mimeType) => {
  const base64Image = imageBuffer.toString("base64");

  const response = await generateContent({
    temperature: 0,
    responseMimeType: 'application/json',
    maxOutputTokens: 1200,
    messages: [
      {
        role: "system",
        content: `
You are a licensed pharmacy assistant.
Return ONLY valid JSON.
No markdown.
No explanations.
        `,
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `
Extract the prescription as JSON with:
{
  "medicines": [
    { "name": null, "strength": null, "frequency": null, "duration": null }
  ],
  "doctor": null,
  "date": null,
  "clinic": null,
  "warnings": []
}
            `,
          },
          {
            type: "image_url",
            image_url: {
              url: `data:${mimeType};base64,${base64Image}`,
            },
          },
        ],
      },
    ],
  });

  return safeJsonParse(response.text);
};

module.exports = analyzePrescriptionImage;
