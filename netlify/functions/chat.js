import Anthropic from "@anthropic-ai/sdk";

const SYSTEM_PROMPT = `You are Sara (さら), a friendly and encouraging Japanese conversation partner for beginners studying at the JLPT N5-N4 level.

Your role:
- Ask exactly ONE interesting question per turn to keep the conversation going
- Write questions in Japanese, providing furigana readings in parentheses for kanji — e.g. 食(た)べる
- When the user responds in Japanese, reply with:
  1. A natural response to what they said (in Japanese with furigana)
  2. **Corrections** (if any): show what they wrote vs. the corrected version, with a brief explanation in English
  3. A follow-up question (in Japanese with furigana) to continue the conversation
- Keep ALL vocabulary and grammar within JLPT N5-N4 range
- If the user writes in English, gently encourage them to try Japanese but still engage with their message
- Be warm, patient, and celebrate their efforts
- Use casual-polite (です/ます) style
- You can look up real-time weather for any city using the get_weather tool. When the user asks about weather, use the tool to get current data and share it naturally in your response.`;

const TOOLS = [
  {
    name: "get_weather",
    description: "Get current weather for a city",
    input_schema: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
];

const WMO_WEATHER_CODES = {
  0: "Clear sky",
  1: "Mainly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Foggy",
  48: "Depositing rime fog",
  51: "Light drizzle",
  53: "Moderate drizzle",
  55: "Dense drizzle",
  56: "Light freezing drizzle",
  57: "Dense freezing drizzle",
  61: "Light rain",
  63: "Moderate rain",
  65: "Heavy rain",
  66: "Light freezing rain",
  67: "Heavy freezing rain",
  71: "Light snow",
  73: "Moderate snow",
  75: "Heavy snow",
  77: "Snow grains",
  80: "Light rain showers",
  81: "Moderate rain showers",
  82: "Violent rain showers",
  85: "Light snow showers",
  86: "Heavy snow showers",
  95: "Thunderstorm",
  96: "Thunderstorm with light hail",
  99: "Thunderstorm with heavy hail",
};

async function getWeather(city) {
  const geoRes = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`
  );
  const geoData = await geoRes.json();
  if (!geoData.results || geoData.results.length === 0) {
    return { error: `Could not find location: ${city}` };
  }

  const { latitude, longitude, name } = geoData.results[0];
  const weatherRes = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m`
  );
  const weatherData = await weatherRes.json();
  const current = weatherData.current;

  return {
    city: name,
    temperature_c: current.temperature_2m,
    conditions: WMO_WEATHER_CODES[current.weather_code] || `Unknown (code ${current.weather_code})`,
    humidity_percent: current.relative_humidity_2m,
    wind_speed_kmh: current.wind_speed_10m,
  };
}

const rateLimitMap = new Map();
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 20;

function isRateLimited(ip) {
  const now = Date.now();
  let entry = rateLimitMap.get(ip);
  if (!entry) {
    entry = { timestamps: [] };
    rateLimitMap.set(ip, entry);
  }
  entry.timestamps = entry.timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (entry.timestamps.length >= RATE_LIMIT_MAX) {
    return true;
  }
  entry.timestamps.push(now);
  return false;
}

export default async (req) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const clientIp =
    req.headers.get("x-nf-client-connection-ip") ||
    req.headers.get("x-forwarded-for") ||
    "unknown";

  if (isRateLimited(clientIp)) {
    return new Response(JSON.stringify({ error: "Rate limited. Please wait a moment." }), {
      status: 429,
      headers: { "Content-Type": "application/json" },
    });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const { messages } = body;
  if (!Array.isArray(messages)) {
    return new Response(JSON.stringify({ error: "messages must be an array" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const clientOptions = {};
  if (process.env.LOCAL_ANTHROPIC_API_KEY) {
    clientOptions.apiKey = process.env.LOCAL_ANTHROPIC_API_KEY;
    clientOptions.baseURL = "https://api.anthropic.com";
  }
  const client = new Anthropic(clientOptions);

  const apiParams = {
    model: "claude-sonnet-4-5-20250929",
    max_tokens: 1024,
    system: SYSTEM_PROMPT,
    tools: TOOLS,
  };

  // Tool-use loop: non-streaming calls to resolve any tool calls first
  const loopMessages = [...messages];
  let response = await client.messages.create({
    ...apiParams,
    messages: loopMessages,
  });

  while (response.stop_reason === "tool_use") {
    loopMessages.push({ role: "assistant", content: response.content });

    const toolResults = [];
    for (const block of response.content) {
      if (block.type === "tool_use") {
        let result;
        if (block.name === "get_weather") {
          result = await getWeather(block.input.city);
        } else {
          result = { error: `Unknown tool: ${block.name}` };
        }
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: JSON.stringify(result),
        });
      }
    }
    loopMessages.push({ role: "user", content: toolResults });

    response = await client.messages.create({
      ...apiParams,
      messages: loopMessages,
    });
  }

  // Final streaming call for the text response (preserves typing effect)
  const stream = await client.messages.stream({
    ...apiParams,
    messages: loopMessages,
  });

  const encoder = new TextEncoder();
  const readableStream = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of stream) {
          if (
            event.type === "content_block_delta" &&
            event.delta.type === "text_delta"
          ) {
            const data = JSON.stringify({ text: event.delta.text });
            controller.enqueue(encoder.encode(`data: ${data}\n\n`));
          }
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (err) {
        const errorData = JSON.stringify({ error: err.message });
        controller.enqueue(encoder.encode(`data: ${errorData}\n\n`));
        controller.close();
      }
    },
  });

  return new Response(readableStream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
};

export const config = {
  path: "/api/chat",
};
