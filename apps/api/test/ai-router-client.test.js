import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createQuestControlAi, getQuestControlAiModels, questControlAiSelection } from "../src/ai-router-client.js";

const routerUrl = "https://router.example.test";
const token = "t".repeat(40);
const documentRunnerUrl = "http://document-runner:8080";
const photo = { mimeType: "image/png", base64: "AA==", title: "Уборка", criteria: ["Чистый пол"] };
const json = result => Response.json({ result });

test("sends photo evidence and criteria only to the dedicated authenticated route", async () => {
  const runAi = createQuestControlAi({ routerUrl, token, fetcher: async (url, options) => {
    assert.equal(url.href, routerUrl + "/api/service/questcontrol/infer");
    assert.equal(options.headers.Authorization, "Bearer " + token);
    const body = JSON.parse(options.body);
    assert.equal(body.operation, "evaluatePhoto");
    assert.deepEqual(body.image, { mimeType: photo.mimeType, base64: photo.base64 });
    assert.match(body.prompt, /Чистый пол/);
    return json({ verdict: "REWORK", explanation: "Пол не виден." });
  } });

  assert.deepEqual(await runAi("evaluatePhoto", photo), { verdict: "REWORK", explanation: "Пол не виден." });
});

test("prepares oversized photo sets without dropping attachments and asks for one combined verdict", async () => {
  const image = { mimeType: "image/png", base64: "AAAA" };
  const prepared = [image, { ...image, base64: "AAAB" }];
  const requests = [];
  const runAi = createQuestControlAi({ routerUrl, token, documentRunnerUrl, fetcher: async (url, options) => {
    requests.push(url.pathname);
    const body = JSON.parse(options.body);
    if (url.origin === documentRunnerUrl) {
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(body.images.length, 2);
      return Response.json({ images: prepared });
    }
    assert.equal(body.operation, "evaluatePhoto");
    assert.equal(body.image, undefined);
    assert.deepEqual(body.images, prepared);
    assert.match(body.prompt, /one set/);
    assert.match(body.prompt, /avoid counting the same item/);
    assert.match(body.prompt, /Касса/);
    return json({ verdict: "REWORK", explanation: "Камера у кассы не подтверждена." });
  } });
  const result = await runAi("evaluatePhotoSet", { title: "Проверка восьми камер", criteria: ["Видны все камеры"],
    comments: "Касса отмечена на втором фото", images: Array(2).fill({ ...image, base64: "AAAA".repeat(1_100_000) }) });
  assert.equal(result.verdict, "REWORK");
  assert.deepEqual(requests, ["/prepare-audit-photos", "/api/service/questcontrol/infer"]);
});

test("extracts document in the local runner and submits referenced text in bounded batches", async () => {
  const draft = {
    title: "Проверка звука", sourceReference: "Страница 1", instructions: "Выполнить тест",
    expectedResult: "Чистый звук", evidenceTypes: ["READING"], scheduleKind: "INTERVAL", intervalMonths: 6,
  };
  const dutyQuote = "Alle sechs Monate wird die Tonanlage geprüft.";
  const documentText = dutyQuote + "\n" + Array.from({ length: 5000 }, (_, index) => `item-${index} `).join("");
  const requests = [];
  const runAi = createQuestControlAi({ routerUrl, token, documentRunnerUrl, fetcher: async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url: url.href, body });
    if (url.origin === documentRunnerUrl) {
      assert.equal(options.headers.Authorization, undefined);
      assert.deepEqual(body, { base64: "AA==", mimeType: "application/pdf" });
      return Response.json({
        sections: [{ reference: "Страница 1", text: documentText }],
        unreadableSections: ["Страница 2"],
      });
    }
    assert.equal(body.operation, "extractRequirements");
    assert.equal(body.image, undefined);
    assert.equal(body.base64, undefined);
    assert.ok(body.prompt.length < 12_000);
    assert.match(body.prompt, /Страница 1/);
    assert.match(body.prompt, /Set scheduleKind to MONTHLY/);
    const batch = JSON.parse(body.prompt.split("\nData: ")[1]);
    const requirements = batch.some(section => section.text.includes(dutyQuote)) ? [{
      ...draft, auditBasis: { kind: "VERIFICATION_DUTY", dutyQuote, timingQuote: "Alle sechs Monate", timingReference: "Страница 1" },
    }] : [];
    return json({ requirements, unreadableSections: ["Неясен срок из приложения"] });
  } });

  const result = await runAi("extractRequirements", { filename: "license.pdf", mimeType: "application/pdf", base64: "AA==" });
  const chunks = requests.slice(1).flatMap(({ body }) => JSON.parse(body.prompt.split("\nData: ")[1]));
  let coveredUntil = 0;
  for (const chunk of chunks) {
    assert.equal(chunk.reference, "Страница 1");
    const start = documentText.indexOf(chunk.text);
    assert.ok(start >= 0 && start <= coveredUntil);
    coveredUntil = Math.max(coveredUntil, start + chunk.text.length);
  }
  assert.equal(coveredUntil, documentText.length);
  assert.deepEqual(result.requirements, [{ ...draft, photoCriteria: [] }]);
  assert.deepEqual(result.unreadableSections, ["Страница 2", "Неясен срок из приложения"]);
});

test("rejects unavailable, unconfigured, or invalid agent results", async () => {
  const invalid = createQuestControlAi({ routerUrl, token, fetcher: async () => json({ verdict: "APPROVED" }) });
  await assert.rejects(invalid("evaluatePhoto", photo), { code: "AI_ROUTER_INVALID_RESULT" });
  const unavailable = createQuestControlAi({ routerUrl, token, fetcher: async () => new Response(null, { status: 503 }) });
  await assert.rejects(unavailable("evaluatePhoto", photo), { code: "AI_ROUTER_UNAVAILABLE" });
  const timedOut = createQuestControlAi({ routerUrl, token, fetcher: async () => new Response(null, { status: 504 }) });
  await assert.rejects(timedOut("evaluatePhoto", photo), { code: "AI_ROUTER_TIMEOUT" });
  const missing = createQuestControlAi({ routerUrl, token: "", fetcher: async () => assert.fail("network request") });
  await assert.rejects(missing("evaluatePhoto", photo), { code: "AI_ROUTER_NOT_CONFIGURED" });
});

test("preserves valid drafts and splits an overlong review note without losing its text", async () => {
  const draft = {
    title: "Проверка звука", sourceReference: "Страница 3", instructions: "Проверить звук",
    expectedResult: "Звук без помех", evidenceTypes: ["READING"], scheduleKind: "MONTHLY",
  };
  const dutyQuote = "Monatlich ist die Tonanlage zu prüfen.";
  const grounded = {
    ...draft, auditBasis: { kind: "VERIFICATION_DUTY", dutyQuote, timingQuote: "Monatlich", timingReference: "Страница 3" },
  };
  const longNote = "а".repeat(145) + " " + "б".repeat(145);
  const invalid = {
    ...grounded, scheduleKind: "FIXED", fixedWindowStart: "2026-11-30", fixedDate: "2026-11-28",
  };
  const run = (requirements, unreadableSections) => createQuestControlAi({ routerUrl, token, documentRunnerUrl,
    fetcher: async url => url.origin === documentRunnerUrl
      ? Response.json({ sections: [{ reference: "Страница 3", text: dutyQuote }], unreadableSections: [] })
      : json({ requirements, unreadableSections }),
  })("extractRequirements", { mimeType: "application/pdf", base64: "AA==" });

  const result = await run([grounded, invalid], [longNote, { unexpected: true }]);
  assert.deepEqual(result.requirements, [{ ...draft, photoCriteria: [] }]);
  assert.match(result.unreadableSections[0], /Страница 3.*сверки/);
  assert.ok(result.unreadableSections.every(note => note.length <= 250));
  assert.equal(result.unreadableSections.slice(1).join(" "), longNote);
  await assert.rejects(run([invalid], []), { code: "AI_ROUTER_INVALID_RESULT" });
});

test("omits staffing rules for parallel games with no audit duty", async () => {
  const staffingRule = "Bei parallelen Spielen sind zwei Operatoren gleichzeitig erforderlich.";
  const runAi = createQuestControlAi({ routerUrl, token, documentRunnerUrl, fetcher: async (url, options) => {
    if (url.origin === documentRunnerUrl) {
      return Response.json({ sections: [{ reference: "Страница 1", text: staffingRule }], unreadableSections: [] });
    }
    const { prompt } = JSON.parse(options.body);
    assert.ok(prompt.includes(staffingRule));
    assert.match(prompt, /Omit ordinary operating rules, staffing counts during parallel games/);
    assert.match(prompt, /A source-mandated documented or periodic review of staffing can qualify/);
    return json({ requirements: [] });
  } });
  assert.deepEqual(await runAi("extractRequirements", { mimeType: "application/pdf", base64: "AA==" }), {
    requirements: [], unreadableSections: [],
  });
});

test("keeps a documented staffing review whose schedule continues on the next page", async () => {
  const staffingRule = "Bei parallelen Spielen sind zwei Operatoren gleichzeitig erforderlich.";
  const dutyQuote = "Der Personalnachweis für den Parallelbetrieb ist zu überprüfen und zu dokumentieren.";
  const timingQuote = "alle sechs Monate";
  const firstPage = staffingRule + "\n" + "x\n".repeat(2040) + dutyQuote.replace("überprüfen", "überprü-\nfen");
  const secondPage = `Die Prüfung des Personalnachweises erfolgt ${timingQuote}.\n` + "x".repeat(6500);
  const draft = {
    title: "Проверка журнала персонала", sourceReference: "Страница 1", instructions: "Проверить и сохранить журнал",
    expectedResult: "Журнал проверен", evidenceTypes: ["FILE"], scheduleKind: "INTERVAL", intervalMonths: 6,
  };
  const auditBasis = { kind: "RECORD_DUTY", dutyQuote, timingQuote, timingReference: "Страница 2" };
  const runAi = createQuestControlAi({ routerUrl, token, documentRunnerUrl, fetcher: async (url, options) => {
    if (url.origin === documentRunnerUrl) {
      return Response.json({
        sections: [{ reference: "Страница 1", text: firstPage }, { reference: "Страница 2", text: secondPage }],
        unreadableSections: [],
      });
    }
    const { prompt } = JSON.parse(options.body);
    const [context, data] = prompt.split("\nData: ");
    if (!JSON.parse(data).some(section => section.reference === "Страница 1")) return json({ requirements: [] });
    assert.ok(context.includes(timingQuote));
    return json({ requirements: [
      { ...draft, auditBasis },
      { ...draft, title: "Количество операторов", auditBasis: { ...auditBasis, dutyQuote: staffingRule, timingQuote: "alle vier Monate" } },
    ] });
  } });
  const result = await runAi("extractRequirements", { mimeType: "application/pdf", base64: "AA==" });
  assert.deepEqual(result.requirements, [{ ...draft, photoCriteria: [] }]);
  assert.match(result.unreadableSections[0], /Страница 1.*сверки/);
});

test("finds citations under repeated DOCX headings", async () => {
  const reference = "Maintenance";
  const firstDuty = "Test the alarm every six months.";
  const secondDuty = "Check the backup battery monthly.";
  const drafts = [
    { title: "Проверка сигнализации", scheduleKind: "INTERVAL", intervalMonths: 6 },
    { title: "Проверка батареи", scheduleKind: "MONTHLY" },
  ].map(draft => ({ ...draft, sourceReference: reference, instructions: "Выполнить проверку", expectedResult: "Готово", evidenceTypes: ["FILE"] }));
  const runAi = createQuestControlAi({ routerUrl, token, documentRunnerUrl, fetcher: async url => {
    if (url.origin === documentRunnerUrl) {
      return Response.json({ sections: [firstDuty, secondDuty].map(text => ({ reference, text })), unreadableSections: [] });
    }
    return json({ requirements: [
      { ...drafts[0], auditBasis: { kind: "VERIFICATION_DUTY", dutyQuote: firstDuty, timingQuote: "every six months", timingReference: reference } },
      { ...drafts[1], auditBasis: { kind: "VERIFICATION_DUTY", dutyQuote: secondDuty, timingQuote: "monthly", timingReference: reference } },
    ], unreadableSections: [] });
  } });
  const result = await runAi("extractRequirements", { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", base64: "AA==" });
  assert.deepEqual(result.requirements, drafts.map(draft => ({ ...draft, photoCriteria: [] })));
  assert.deepEqual(result.unreadableSections, []);
});

test("reads the server catalog and routes saved choices independently", async () => {
  const models = {
    creation: { defaultModel: "light-default", models: ["light-default", "luna"] },
    photo: { defaultModel: "vision-default", models: ["vision-default", "vision"] },
  };
  const choice = { creation: "luna", photo: "vision" };
  const fetcher = async (url, options) => {
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    if (url.pathname.endsWith("/models")) return Response.json(models);
    const body = JSON.parse(options.body);
    assert.equal(body.selectedModel, body.operation === "evaluatePhoto" ? "vision" : "luna");
    return json(body.operation === "evaluatePhoto"
      ? { verdict: "ACCEPTED", explanation: "Готово" }
      : { requirement: { title: "Test", instructions: "Test", expectedResult: "OK", scheduleKind: "MONTHLY", evidenceTypes: ["COMMENT"] } });
  };
  assert.deepEqual(await getQuestControlAiModels({ routerUrl, token, fetcher }), { configured: true, models });
  const runAi = createQuestControlAi({ routerUrl, token, fetcher, getModelSelection: async () => choice });
  assert.equal((await runAi("draftRequirement", { description: "Test" })).requirement.title, "Test");
  assert.equal((await runAi("evaluatePhoto", photo)).verdict, "ACCEPTED");
});

test("model settings are restricted to managers and persisted only for allowed selections", async () => {
  const source = await readFile(new URL("../src/server.js", import.meta.url), "utf8");
  const route = source.slice(source.indexOf("const complianceAiSettingsKey"), source.indexOf('app.get("/settings/time-to-grow"'));
  const handlers = {};
  let stored;
  const saved = [];
  const dependencies = {
    app: {
      get: (...args) => { handlers.get = args.at(-1); },
      put: (...args) => { handlers.put = args.at(-1); },
    },
    auth() {}, questControlAiSelection, createQuestControlAi,
    getQuestControlAiModels: async () => ({
      configured: true,
      models: { creation: { defaultModel: "light", models: ["light", "luna"] }, photo: { defaultModel: "vision", models: ["vision"] } },
    }),
    db: { async query(sql, args) {
      if (sql.startsWith("SELECT")) return { rows: stored ? [{ encrypted_value: stored }] : [] };
      stored = args[1];
      saved.push(JSON.parse(stored));
    } },
    encryptSetting: JSON.stringify, decryptSetting: JSON.parse, audit: async () => {},
  };
  new Function(...Object.keys(dependencies), route)(...Object.values(dependencies));
  async function request(method, role, body) {
    const result = {
      statusCode: 200, status(code) { this.statusCode = code; return this; },
      json(value) { this.value = value; },
    };
    await handlers[method]({ user: { role, sub: "admin" }, body }, result);
    return result;
  }
  assert.equal((await request("get", "TECHNICIAN")).statusCode, 403);
  assert.equal((await request("put", "TECHNICIAN", { creation: "luna", photo: null })).statusCode, 403);
  assert.equal((await request("put", "ADMIN", { creation: "vision", photo: null })).statusCode, 409);
  assert.deepEqual(saved, []);
  assert.equal((await request("put", "ADMIN", { creation: "luna", photo: null })).statusCode, 200);
  assert.deepEqual((await request("get", "OWNER")).value.selection, { creation: "luna", photo: null });
  assert.equal((await request("put", "OWNER", { creation: null, photo: null })).statusCode, 200);
  assert.deepEqual(saved, [{ creation: "luna", photo: null }, { creation: null, photo: null }]);
});
