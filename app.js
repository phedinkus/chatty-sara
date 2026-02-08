const messagesEl = document.getElementById("messages");
const form = document.getElementById("chat-form");
const input = document.getElementById("user-input");
const sendBtn = document.getElementById("send-btn");
const newChatBtn = document.getElementById("new-chat");

let messages = [];
let streaming = false;

function setStreaming(value) {
  streaming = value;
  sendBtn.disabled = value;
  input.disabled = value;
}

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function formatText(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br>");
}

function addMessageBubble(role) {
  const div = document.createElement("div");
  div.className = `message ${role}`;
  messagesEl.appendChild(div);
  scrollToBottom();
  return div;
}

async function sendToApi(msgs) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: msgs }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "Request failed" }));
    throw new Error(err.error || `HTTP ${res.status}`);
  }

  return res.body;
}

async function streamResponse(body, bubble) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let fullText = "";
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();

    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const payload = line.slice(6);
      if (payload === "[DONE]") continue;

      try {
        const { text, error } = JSON.parse(payload);
        if (error) throw new Error(error);
        if (text) {
          fullText += text;
          bubble.innerHTML = formatText(fullText);
          scrollToBottom();
        }
      } catch (e) {
        if (e.message !== "Unexpected end of JSON input") {
          console.error("Stream parse error:", e);
        }
      }
    }
  }

  return fullText;
}

async function getAssistantResponse() {
  setStreaming(true);
  const bubble = addMessageBubble("assistant");

  try {
    const body = await sendToApi(messages);
    const fullText = await streamResponse(body, bubble);
    messages.push({ role: "assistant", content: fullText });
  } catch (err) {
    bubble.textContent = `Error: ${err.message}`;
  } finally {
    setStreaming(false);
  }
}

function startConversation() {
  messages = [{ role: "user", content: "こんにちは！" }];
  messagesEl.innerHTML = "";
  getAssistantResponse();
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || streaming) return;

  input.value = "";
  messages.push({ role: "user", content: text });
  addMessageBubble("user").textContent = text;
  getAssistantResponse();
});

newChatBtn.addEventListener("click", () => {
  if (streaming) return;
  startConversation();
});

startConversation();
