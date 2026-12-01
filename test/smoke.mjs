/**
 * Smoke test dla mcp-wl-vat - test na ZYWYM API wl-api.mf.gov.pl.
 *
 * UWAGA: to zapytanie ZUZYWA slot z dziennego limitu 100 zapytan/dzien
 * (metoda search) + kawalek limitu check (5000/dzien). Nie odpalaj tego
 * testu w petli.
 *
 * Sprawdza:
 *   1. tools/list -> 4 tooly
 *   2. search_nip na prawdziwym, znanym NIP (ORLEN, 7740001454) -> realne dane
 *   3. search_nip na NIP ze zla suma kontrolna -> blad LOKALNY (invalid_nip),
 *      bez zuzycia limitu dziennego (bo nie powinno nawet wyjsc zapytanie do MF)
 *   4. check_nip_bank_account na ORLEN + zmyslonym numerze konta (same zera) ->
 *      POTWIERDZONE EMPIRYCZNIE: MF odrzuca to kodem WL-111 (zla suma kontrolna NRB)
 *
 * Usage: node test/smoke.mjs
 */

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(__dirname, "../dist/index.js");

let idCounter = 1;
function makeRequest(method, params) {
    return JSON.stringify({ jsonrpc: "2.0", id: idCounter++, method, params });
}

async function runSmoke() {
    console.log("--- mcp-wl-vat smoke test ---\n");
    console.log(`Server binary: ${SERVER}\n`);

    const child = spawn("node", [SERVER], { stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.on("data", (d) => process.stderr.write(`[server stderr] ${d}`));

    const rl = createInterface({ input: child.stdout });
    const pending = new Map();
    rl.on("line", (line) => {
        if (!line.trim()) return;
        try {
            const msg = JSON.parse(line);
            if (msg.id !== undefined && pending.has(msg.id)) {
                const { resolve, reject } = pending.get(msg.id);
                pending.delete(msg.id);
                if (msg.error) reject(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
                else resolve(msg.result);
            }
        } catch {
            // linie diagnostyczne, ignoruj
        }
    });

    function send(method, params) {
        return new Promise((resolvePromise, reject) => {
            const req = makeRequest(method, params);
            const id = JSON.parse(req).id;
            pending.set(id, { resolve: resolvePromise, reject });
            child.stdin.write(req + "\n");
        });
    }

    let failures = 0;
    function assertTrue(cond, label) {
        if (cond) {
            console.log(`  PASS: ${label}`);
        } else {
            console.log(`  FAIL: ${label}`);
            failures++;
        }
    }

    await send("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "smoke", version: "0" },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

    console.log("TEST 1: tools/list");
    const list = await send("tools/list", {});
    const names = list.tools.map((t) => t.name).sort();
    console.log(`  tools: ${names.join(", ")}`);
    assertTrue(names.length === 4, "4 tooly zarejestrowane");
    assertTrue(names.includes("search_nip") && names.includes("check_nip_bank_account"), "search_nip i check_nip_bank_account obecne");

    console.log("\nTEST 2: search_nip na ORLEN (7740001454) - powinien byc podatnik VAT czynny");
    const orlen = await send("tools/call", { name: "search_nip", arguments: { nip: "7740001454" } });
    const orlenText = orlen.content?.[0]?.text ?? "";
    console.log("  " + orlenText.split("\n").slice(0, 5).join("\n  "));
    assertTrue(!orlen.isError, "brak isError");
    assertTrue(/ORLEN/i.test(orlenText), "nazwa zawiera ORLEN");
    assertTrue(/Czynny/i.test(orlenText), "status VAT: Czynny");
    assertTrue(Array.isArray(orlen.structuredContent?.citations) && orlen.structuredContent.citations.length === 1, "structuredContent.citations ma 1 wpis");

    console.log("\nTEST 3: search_nip z ZLA suma kontrolna (7740001455) - blad LOKALNY, bez sieci");
    const badNip = await send("tools/call", { name: "search_nip", arguments: { nip: "7740001455" } });
    const badNipText = badNip.content?.[0]?.text ?? "";
    console.log("  " + badNipText);
    assertTrue(badNip.isError === true, "isError=true");
    assertTrue(badNipText.startsWith("[invalid_nip]"), "kod bledu invalid_nip (lokalny, przed wyslaniem zapytania)");

    console.log("\nTEST 4: check_nip_bank_account - ORLEN + zmyslony numer konta (same zera)");
    // POTWIERDZONE EMPIRYCZNIE (2026-08-05): MF odrzuca numery ze zla suma
    // kontrolna NRB kodem WL-111, NIEZALEZNIE od poprawnej dlugosci 26 cyfr.
    // Od 1.1.0 suma NRB jest sprawdzana LOKALNIE, wiec ten przypadek konczy sie
    // tym samym kodem invalid_bank_account BEZ zapytania do MF.
    const check = await send("tools/call", {
        name: "check_nip_bank_account",
        arguments: { nip: "7740001454", bank_account: "00000000000000000000000000" },
    });
    const checkText = check.content?.[0]?.text ?? "";
    console.log("  " + checkText.split("\n").slice(0, 3).join("\n  "));
    assertTrue(check.isError === true, "isError=true (WL-111 - zla suma kontrolna NRB)");
    assertTrue(checkText.startsWith("[invalid_bank_account]"), "kod bledu invalid_bank_account (zmapowany z WL-111)");

    console.log(`\n--- Podsumowanie: ${failures === 0 ? "wszystkie testy przeszly" : failures + " niepowodzen"} ---`);
    child.kill();
    process.exit(failures === 0 ? 0 : 1);
}

runSmoke().catch((err) => {
    console.error("Smoke test error:", err);
    process.exit(1);
});
