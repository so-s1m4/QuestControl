import test from "node:test";
import assert from "node:assert/strict";
import { TelegramBot, escapeTelegramHtml, renderTelegramTemplate } from "../src/telegram.js";

test("Telegram templates escape booking values while preserving owner formatting", () => {
  const message = renderTelegramTemplate("<b>{{customerName}}</b> · {{location}}", {
    customerName: "A & B <team>",
    location: "Wien",
  });
  assert.equal(message, "<b>A &amp; B &lt;team&gt;</b> · Wien");
});

test("Telegram HTML escaping handles all special markup characters", () => {
  assert.equal(escapeTelegramHtml("<x>&"), "&lt;x&gt;&amp;");
});

test("TelegramBot sendPhoto and sendAnimation dispatch multipart payloads", async () => {
  const originalFetch = globalThis.fetch;
  let calledUrl = "";
  let calledBody = null;

  globalThis.fetch = async (url, options = {}) => {
    calledUrl = String(url);
    calledBody = options.body;
    return {
      ok: true,
      json: async () => ({ ok: true, result: { message_id: 99 } }),
    };
  };

  try {
    const bot = new TelegramBot({ token: "123456:ABC-DEF-GHI-JKL-MNO-PQR-STU-VWX-YZ" });
    const photoBuffer = Buffer.from("fake-jpeg");

    await bot.sendPhoto(1234567, photoBuffer, "<b>Photo caption</b>");
    assert.ok(calledUrl.endsWith("/sendPhoto"));
    assert.ok(calledBody instanceof FormData);
    assert.equal(calledBody.get("chat_id"), "1234567");
    assert.equal(calledBody.get("caption"), "<b>Photo caption</b>");

    const animBuffer = Buffer.from("fake-gif");
    await bot.sendAnimation(1234567, animBuffer, "<b>Animation caption</b>");
    assert.ok(calledUrl.endsWith("/sendAnimation"));
    assert.ok(calledBody instanceof FormData);
    assert.equal(calledBody.get("chat_id"), "1234567");
    assert.equal(calledBody.get("caption"), "<b>Animation caption</b>");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("TelegramBot sends the audit PDF as a multipart document", async () => {
  const previous = globalThis.fetch;
  const pdf = Buffer.from("%PDF-1.7\n");
  globalThis.fetch = async (url, options) => {
    assert.match(String(url), /\/sendDocument$/);
    assert.equal(options.body.get("chat_id"), "42");
    assert.equal(options.body.get("caption"), "Готовый аудит");
    const file = options.body.get("document");
    assert.equal(file.name, "audit.pdf");
    assert.equal(file.type, "application/pdf");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
    return Response.json({ ok: true, result: { message_id: 17 } });
  };
  try {
    const bot = new TelegramBot({ token: "test" });
    assert.deepEqual(await bot.sendDocument(42, pdf, "audit.pdf", "Готовый аудит"), { message_id: 17 });
  } finally { globalThis.fetch = previous; }
});
