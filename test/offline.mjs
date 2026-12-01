#!/usr/bin/env node
// Offline testy - walidacja sum kontrolnych, formatowanie, detekcja komunikatu
// o limicie dziennym. Zero sieci. Wymaga `npm run build`.

import assert from "node:assert/strict";

import {
    normalizeDigits,
    isValidNipFormat,
    isValidNipChecksum,
    isValidRegonFormat,
    isValidRegonChecksum,
    isValidBankAccountFormat,
    isValidDateFormat,
    isValidNrbChecksum,
    isFutureDate,
    normalizeNip,
    normalizeAccount,
    todayISO,
} from "../dist/validate.js";
import {
    buildSubjectCitation,
    formatSubject,
    looksLikeDailyLimitError,
    looksLikeInvalidAccountMessage,
    formatAccounts,
    formatPersons,
    parseMfError,
} from "../dist/format.js";

let passed = 0;
function check(label, fn) {
    try {
        fn();
        console.log("ok -", label);
        passed++;
    } catch (err) {
        console.error("FAIL -", label);
        console.error("  ", err.message);
        process.exitCode = 1;
    }
}

// --- normalizeDigits ---
check("normalizeDigits usuwa myslniki i spacje", () => {
    assert.equal(normalizeDigits("774-000-14-54"), "7740001454");
    assert.equal(normalizeDigits("774 000 14 54"), "7740001454");
});

// --- NIP: ORLEN S.A. = 7740001454 (znany, poprawny NIP z dzisiejszych testow krs) ---
check("NIP ORLEN (7740001454) ma poprawna sume kontrolna", () => {
    assert.equal(isValidNipFormat("7740001454"), true);
    assert.equal(isValidNipChecksum("7740001454"), true);
});

check("NIP z jedna zla cyfra na koncu odrzucony przez sume kontrolna", () => {
    // Ostatnia cyfra 7740001454 to 4 - zmieniamy na 5, suma kontrolna nie zgadza sie.
    assert.equal(isValidNipChecksum("7740001455"), false);
});

check("NIP zly format (9 cyfr) odrzucony przed sprawdzeniem sumy", () => {
    assert.equal(isValidNipFormat("774000145"), false);
    assert.equal(isValidNipChecksum("774000145"), false);
});

check("NIP z litera odrzucony", () => {
    assert.equal(isValidNipChecksum("774000145A"), false);
});

// --- REGON ---
// REGON syntetyczny (wyliczony recznie z algorytmu, NIE przypisany do zadnej
// prawdziwej firmy - nie chcemy w tescie zakladac niezweryfikowanego faktu
// o konkretnym podmiocie): cyfry 1-8 = 12345678, suma kontrolna wg wag
// 8,9,2,3,4,5,6,7 -> 192 mod 11 = 5 -> "123456785".
check("REGON syntetyczny (123456785) - format i suma kontrolna", () => {
    assert.equal(isValidRegonFormat("123456785"), true);
    assert.equal(isValidRegonChecksum("123456785"), true);
});

check("REGON z bledna suma kontrolna odrzucony", () => {
    assert.equal(isValidRegonChecksum("123456786"), false);
});

check("REGON-14 (jednostka lokalna) przechodzi walidacje formatu bez checksumu", () => {
    assert.equal(isValidRegonFormat("12345678500017"), true);
    // Nie mamy zaimplementowanej sumy kontrolnej REGON-14 - funkcja ma
    // fallbackowac do sprawdzenia samego formatu (14 cyfr), nie odrzucac.
    assert.equal(isValidRegonChecksum("12345678500017"), true);
});

check("REGON zly format (8 cyfr) odrzucony", () => {
    assert.equal(isValidRegonFormat("12345678"), false);
});

// --- Rachunek bankowy ---
check("Rachunek 26-cyfrowy przechodzi walidacje formatu", () => {
    assert.equal(isValidBankAccountFormat("38109017950000000151316514".slice(0, 26)), true);
});

check("Rachunek z prefiksem PL (28 znakow) odrzucony - trzeba podac bez PL", () => {
    assert.equal(isValidBankAccountFormat("PL38109017950000000151316514"), false);
});

check("Rachunek za krotki odrzucony", () => {
    assert.equal(isValidBankAccountFormat("12345"), false);
});

// --- Data ---
check("Data w formacie YYYY-MM-DD poprawna", () => {
    assert.equal(isValidDateFormat("2026-08-05"), true);
});

check("Data w zlym formacie (DD-MM-YYYY) odrzucona", () => {
    assert.equal(isValidDateFormat("05-08-2026"), false);
});

check("Data nieistniejaca (miesiac 13) odrzucona", () => {
    assert.equal(isValidDateFormat("2026-13-05"), false);
});

// --- Detekcja limitu dziennego (best-effort, patrz komentarz w format.ts) ---
check("Komunikat 'Limit żądań dla tego adresu IP został na dziś wyczerpany' wykryty jako limit", () => {
    assert.equal(
        looksLikeDailyLimitError("Limit żądań dla tego adresu IP został na dziś wyczerpany."),
        true,
    );
});

check("Zwykly blad 'not found' NIE jest false-positive jako limit", () => {
    assert.equal(looksLikeDailyLimitError("Subject not found for given NIP."), false);
});

check("Komunikat z 'limit' ale bez slowa o dobie/wyczerpaniu nie jest false-positive", () => {
    assert.equal(looksLikeDailyLimitError("There is a limit of 26 digits for bank account."), false);
});

// --- Detekcja WL-111 (potwierdzone na zywo 2026-08-05: MF odrzuca zla sume
// kontrolna NRB tym kodem, niezaleznie od poprawnej dlugosci 26 cyfr) ---
check("Komunikat z kodem WL-111 wykryty jako nieprawidlowy rachunek", () => {
    assert.equal(
        looksLikeInvalidAccountMessage("Blad: WL-111 - Nieprawidlowy numer konta bankowego"),
        true,
    );
});

check("Polski tekst 'nieprawidlowy numer konta' wykryty bez kodu WL-111", () => {
    assert.equal(looksLikeInvalidAccountMessage("Podano nieprawidłowy numer konta."), true);
});

check("Zwykly blad 'not found' NIE jest false-positive jako nieprawidlowy rachunek", () => {
    assert.equal(looksLikeInvalidAccountMessage("Subject not found."), false);
});

// --- Formatowanie / citations ---
const fixtureSubject = {
    name: "ORLEN SPÓŁKA AKCYJNA",
    nip: "7740001454",
    statusVat: "Czynny",
    regon: "61018820100000",
    krs: "0000028860",
    residenceAddress: "PŁOCK",
    accountNumbers: ["38109017950000000151316514"],
    hasVirtualAccounts: false,
};

check("buildSubjectCitation zwraca title/url/nip/status_vat", () => {
    const c = buildSubjectCitation(fixtureSubject, "2026-08-05", "req-123");
    assert.equal(c.title, "ORLEN SPÓŁKA AKCYJNA");
    assert.equal(c.url, "https://www.podatki.gov.pl/wykaz-podatnikow-vat-wyszukiwarka/");
    assert.equal(c.nip, "7740001454");
    assert.equal(c.status_vat, "Czynny");
    assert.equal(c.checked_date, "2026-08-05");
    assert.equal(c.request_id, "req-123");
});

check("formatSubject zawiera NIP, status i date sprawdzenia w tekscie", () => {
    const text = formatSubject(fixtureSubject, "req-123", "05-08-2026 10:00:00", "2026-08-05");
    assert.ok(text.includes("7740001454"));
    assert.ok(text.includes("Czynny"));
    assert.ok(text.includes("2026-08-05"));
    assert.ok(text.includes("req-123"));
});

check("formatSubject nie wysypuje sie na podmiocie bez REGON/KRS/adresu", () => {
    const minimal = { name: "JAN KOWALSKI", nip: "1111111111", statusVat: "Niezarejestrowany" };
    const text = formatSubject(minimal, "req-456", "05-08-2026 10:00:00", "2026-08-05");
    assert.ok(text.includes("brak"));
});

// --- 1.1.0: walidacja NRB, daty, strefa Europe/Warsaw, prefiks PL ---
check("NRB: poprawna suma kontrolna (przyklad PL61 1090 1014 0000 0712 1981 2874)", () => {
    assert.equal(isValidNrbChecksum("61109010140000071219812874"), true);
});
check("NRB: zmieniona cyfra i same zera odrzucone lokalnie", () => {
    assert.equal(isValidNrbChecksum("61109010140000071219812875"), false);
    assert.equal(isValidNrbChecksum("00000000000000000000000000"), false);
});
check("normalizeAccount/normalizeNip usuwaja prefiks PL i spacje", () => {
    assert.equal(normalizeAccount("PL61 1090 1014 0000 0712 1981 2874"), "61109010140000071219812874");
    assert.equal(normalizeNip("PL 774-000-14-54"), "7740001454");
});
check("Data nieistniejaca (31 lutego) odrzucona - Date.parse ja przepuszczal", () => {
    assert.equal(isValidDateFormat("2026-02-31"), false);
    assert.equal(isValidDateFormat("2028-02-29"), true);
});
check("todayISO liczy dzien wg Europe/Warsaw, nie UTC", () => {
    assert.equal(todayISO(new Date("2026-12-31T23:30:00Z")), "2027-01-01"); // zima, UTC+1
    assert.equal(todayISO(new Date("2026-07-01T22:30:00Z")), "2026-07-02"); // lato, UTC+2
    assert.equal(todayISO(new Date("2026-07-01T21:30:00Z")), "2026-07-01");
});
check("isFutureDate wzgledem dnia w Polsce", () => {
    const now = new Date("2026-12-31T23:30:00Z");
    assert.equal(isFutureDate("2027-01-01", now), false);
    assert.equal(isFutureDate("2027-01-02", now), true);
});
check("formatAccounts: limit, laczna liczba, pytany rachunek pierwszy", () => {
    const acc = Array.from({ length: 30 }, (_, i) => String(i).padStart(26, "0"));
    const r = formatAccounts(acc, 5, acc[20]);
    assert.equal(r.total, 30);
    assert.equal(r.listed.length, 5);
    assert.equal(r.listed[0], acc[20]);
    assert.ok(r.text.includes("pokazano 5 z 30"));
    assert.equal(formatAccounts([], 10).text, "brak zarejestrowanych (0)");
});
check("formatPersons: pusta lista vs brak pola vs companyName", () => {
    assert.ok(formatPersons("Reprezentanci", []).includes("pusta lista w wykazie MF"));
    assert.ok(formatPersons("Reprezentanci", undefined).includes("pole nieobecne"));
    assert.ok(formatPersons("Wspolnicy", [{ companyName: "X SA", nip: "1" }]).includes("X SA (NIP 1)"));
    assert.ok(formatPersons("Reprezentanci", [{ firstName: "JAN", lastName: "K" }]).includes("JAN K"));
});
check("parseMfError czyta {code, message} MF", () => {
    assert.deepEqual(parseMfError('{"code":"WL-113","message":"Pole NIP ma nieprawidlowa dlugosc"}'), { code: "WL-113", message: "Pole NIP ma nieprawidlowa dlugosc" });
    assert.equal(parseMfError("<html>"), null);
});

console.log(`\n${passed} testów przeszło.`);
if (process.exitCode) {
    console.error("FAIL offline - patrz błędy wyżej.");
} else {
    console.log("OK offline.");
}
