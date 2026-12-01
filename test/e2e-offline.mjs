#!/usr/bin/env node
// E2E offline: zbudowany serwer (dist/) przez protokol MCP + lokalna atrapa API MF (WL_BASE_URL).
// Fikstury w ksztalcie odpowiedzi wl-api.mf.gov.pl (test/fixtures/*.json) - NIE zapis zywego API.
// Sprawdza: limit wypisywanych rachunkow, reprezentanci/prokurenci/wspolnicy, walidacje lokalne
// (bez zapytania do MF), mapowanie bledow MF (WL-111, WL-1xx, limit), data domyslna Europe/Warsaw.
// Run: npm run build && node test/e2e-offline.mjs

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { todayISO } from "../dist/validate.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const fx = (n) => JSON.parse(readFileSync(join(ROOT, "test", "fixtures", n), "utf-8"));
const DUZA = fx("search-nip-duza-spolka.json");
const MALA = fx("search-nip-mala-spolka.json");
const KONTO = DUZA.result.subject.accountNumbers[200];

async function zAtrapa(odpowiedz, fn) {
  const zapytania = [];
  const s = http.createServer((req, res) => {
    zapytania.push(req.url);
    const [status, body] = odpowiedz(req.url);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const t = new StdioClientTransport({
    command: process.execPath,
    args: [join(ROOT, "dist", "index.js")],
    env: { ...process.env, WL_BASE_URL: `http://127.0.0.1:${s.address().port}` },
    stderr: "ignore",
  });
  const c = new Client({ name: "e2e-offline", version: "1" });
  await c.connect(t);
  try {
    await fn(c, zapytania);
  } finally {
    await c.close();
    s.close();
  }
}
const ok = (body) => () => [200, body];

test("search_nip duza spolka: domyslnie 10 rachunkow + laczna liczba + podpowiedz", async () => {
  await zAtrapa(ok(DUZA), async (c, q) => {
    const r = await c.callTool({ name: "search_nip", arguments: { nip: "774-000-14-54" } });
    assert.notEqual(r.isError, true, r.content[0].text);
    const t = r.content[0].text;
    assert.match(t, /263 rachunkow w wykazie/);
    assert.equal((t.match(/^  - \d{26}/gm) ?? []).length, 10);
    assert.match(t, /pokazano 10 z 263/);
    assert.match(t, /check_nip_bank_account/);
    assert.equal(r.structuredContent.subject.accounts_total, 263);
    assert.equal(r.structuredContent.subject.accounts_listed.length, 10);
    assert.equal(r.structuredContent.citations[0].accounts_total, 263);
    assert.ok(t.length < 4000, `tekst za dlugi: ${t.length}`);
    assert.match(q[0], new RegExp(`^/api/search/nip/7740001454\\?date=${todayISO()}$`));
  });
});

test("search_nip max_accounts=0 i =300 (pelna lista), zla wartosc -> invalid_arg bez zapytania", async () => {
  await zAtrapa(ok(DUZA), async (c, q) => {
    let r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454", max_accounts: 0 } });
    assert.equal((r.content[0].text.match(/^  - \d{26}/gm) ?? []).length, 0);
    assert.match(r.content[0].text, /263 rachunkow/);
    r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454", max_accounts: 300 } });
    assert.equal((r.content[0].text.match(/^  - \d{26}/gm) ?? []).length, 263);
    assert.doesNotMatch(r.content[0].text, /pokazano/);
    const n = q.length;
    r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454", max_accounts: -1 } });
    assert.equal(r.structuredContent.error_code, "invalid_arg");
    r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454", max_accounts: 2.5 } });
    assert.equal(r.structuredContent.error_code, "invalid_arg");
    assert.equal(q.length, n, "bledny parametr nie moze zuzyc zapytania do MF");
  });
});

test("puste listy osob: jawnie 'pusta lista w wykazie', nie 'brak danych'", async () => {
  await zAtrapa(ok(DUZA), async (c) => {
    const t = (await c.callTool({ name: "search_nip", arguments: { nip: "7740001454" } })).content[0].text;
    assert.match(t, /Reprezentanci\s*: pusta lista w wykazie MF/);
    assert.match(t, /Prokurenci\s*: pusta lista w wykazie MF/);
    assert.match(t, /Wspolnicy\s*: pusta lista w wykazie MF/);
  });
});

test("reprezentanci/prokurenci/wspolnicy wypisani z firstName/lastName/companyName/nip", async () => {
  await zAtrapa(ok(MALA), async (c) => {
    const r = await c.callTool({ name: "search_nip", arguments: { nip: "1234563218" } });
    const t = r.content[0].text;
    assert.match(t, /Reprezentanci\s*: 1\n  - JAN PRZYKLADOWY/);
    assert.match(t, /Prokurenci\s*: 1\n  - ANNA TESTOWA/);
    assert.match(t, /Wspolnicy\s*: 1\n  - HOLDING PRZYKLADOWY SA \(NIP 5260250995\)/);
    assert.match(t, /Adres dzialalnosci: UL\. TESTOWA 1/);
    assert.equal(r.structuredContent.subject.representatives_count, 1);
    assert.doesNotMatch(t, /undefined|null|\[object Object\]/);
  });
});

test("brak pola listy osob w odpowiedzi -> 'brak danych (pole nieobecne...)'", async () => {
  const s = structuredClone(MALA);
  delete s.result.subject.representatives;
  await zAtrapa(ok(s), async (c) => {
    const t = (await c.callTool({ name: "search_nip", arguments: { nip: "1234563218" } })).content[0].text;
    assert.match(t, /Reprezentanci\s*: brak danych \(pole nieobecne/);
  });
});

test("search_regon: ten sam limit rachunkow", async () => {
  await zAtrapa(ok(DUZA), async (c, q) => {
    const r = await c.callTool({ name: "search_regon", arguments: { regon: "610188201", max_accounts: 3 } });
    assert.notEqual(r.isError, true, r.content[0].text);
    assert.equal((r.content[0].text.match(/^  - \d{26}/gm) ?? []).length, 3);
    assert.match(q[0], /^\/api\/search\/regon\/610188201\?date=/);
  });
});

test("search_bank_account: pytany rachunek pierwszy, reszta ograniczona; prefiks PL i spacje usuwane", async () => {
  const body = { result: { subjects: [DUZA.result.subject], requestId: "FiKcJa-0003", requestDateTime: "01-12-2026 10:02:00" } };
  await zAtrapa(ok(body), async (c, q) => {
    const wejscie = "PL" + KONTO.replace(/(\d{2})(\d{4})(\d{4})/, "$1 $2 $3 ");
    const r = await c.callTool({ name: "search_bank_account", arguments: { bank_account: wejscie } });
    assert.notEqual(r.isError, true, r.content[0].text);
    const t = r.content[0].text;
    assert.match(t, new RegExp(`  - ${KONTO}  <- pytany rachunek`));
    assert.equal((t.match(/^  - \d{26}/gm) ?? []).length, 10);
    assert.equal(r.structuredContent.subjects[0].accounts_listed[0], KONTO);
    assert.match(q[0], new RegExp(`^/api/search/bank-account/${KONTO}\\?date=`));
  });
});

test("walidacja lokalna: zla suma NRB, zly NIP, nieistniejaca i przyszla data -> zero zapytan do MF", async () => {
  await zAtrapa(ok(DUZA), async (c, q) => {
    const zly = KONTO.slice(0, 25) + ((Number(KONTO[25]) + 1) % 10);
    let r = await c.callTool({ name: "check_nip_bank_account", arguments: { nip: "7740001454", bank_account: zly } });
    assert.equal(r.structuredContent.error_code, "invalid_bank_account");
    assert.match(r.content[0].text, /sume kontrolna NRB/);
    r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001455" } });
    assert.equal(r.structuredContent.error_code, "invalid_nip");
    r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454", date: "2026-02-31" } });
    assert.equal(r.structuredContent.error_code, "invalid_date");
    r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454", date: "2999-01-01" } });
    assert.equal(r.structuredContent.error_code, "invalid_date");
    assert.match(r.content[0].text, /przyszlosci/);
    assert.equal(q.length, 0);
  });
});

test("check_nip_bank_account: TAK, NIP z prefiksem PL", async () => {
  const body = { result: { accountAssigned: "TAK", requestId: "FiKcJa-0004", requestDateTime: "01-12-2026 10:03:00" } };
  await zAtrapa(ok(body), async (c, q) => {
    const r = await c.callTool({ name: "check_nip_bank_account", arguments: { nip: "PL7740001454", bank_account: KONTO } });
    assert.equal(r.structuredContent.account_assigned, true);
    assert.match(q[0], new RegExp(`^/api/check/nip/7740001454/bank-account/${KONTO}\\?date=`));
  });
});

test("bledy MF: WL-111 -> invalid_bank_account; WL-1xx -> czytelny upstream_error; limit -> rate_limit_daily", async () => {
  await zAtrapa(() => [400, { code: "WL-111", message: "Nieprawidłowy numer konta bankowego (26 znaków)." }], async (c) => {
    const r = await c.callTool({ name: "check_nip_bank_account", arguments: { nip: "7740001454", bank_account: KONTO } });
    assert.equal(r.structuredContent.error_code, "invalid_bank_account");
  });
  await zAtrapa(() => [400, { code: "WL-118", message: "Data sprzed zakresu rejestru." }], async (c) => {
    const r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454", date: "2010-01-01" } });
    assert.equal(r.structuredContent.error_code, "upstream_error");
    assert.match(r.content[0].text, /WL-118: Data sprzed zakresu rejestru/);
  });
  await zAtrapa(() => [400, { code: "WL-191", message: "Limit zapytań na dziś został wyczerpany." }], async (c) => {
    const r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454" } });
    assert.equal(r.structuredContent.error_code, "rate_limit_daily");
  });
  await zAtrapa(() => [200, "<html>przerwa</html>"], async (c) => {
    const r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454" } });
    assert.equal(r.structuredContent.error_code, "upstream_error");
    assert.match(r.content[0].text, /nie jest JSON-em/);
  });
});

test("subject null -> not_found", async () => {
  await zAtrapa(ok({ result: { subject: null, requestId: "x", requestDateTime: "y" } }), async (c) => {
    const r = await c.callTool({ name: "search_nip", arguments: { nip: "7740001454" } });
    assert.equal(r.structuredContent.error_code, "not_found");
  });
});
