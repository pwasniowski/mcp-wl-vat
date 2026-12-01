// Walidacja identyfikatorow polskich podmiotow - z sumami kontrolnymi, nie
// tylko dlugoscia. Zlapanie literowki PRZED wyslaniem zapytania do MF chroni
// dzienny limit (100 zapytan search / 5000 check) - kazde zapytanie z blednym
// NIP-em to zmarnowany slot z tego limitu.

export function normalizeDigits(s: string): string {
    return s.replace(/[\s-]/g, "");
}

/** NIP: usuwa spacje/myslniki i opcjonalny prefiks "PL" (format NIP UE). */
export function normalizeNip(s: string): string {
    return normalizeDigits(s).replace(/^PL/i, "");
}

/** Rachunek: usuwa spacje/myslniki i opcjonalny prefiks "PL" (format IBAN) - MF przyjmuje 26 cyfr NRB. */
export function normalizeAccount(s: string): string {
    return normalizeDigits(s).replace(/^PL/i, "");
}

export function isValidNipFormat(nip: string): boolean {
    return /^\d{10}$/.test(nip);
}

/**
 * Suma kontrolna NIP: wagi 6,5,7,2,3,4,5,6,7 dla pierwszych 9 cyfr, mod 11.
 * Wynik 10 = NIP niepoprawny strukturalnie (nie istnieje taki numer).
 */
export function isValidNipChecksum(nip: string): boolean {
    if (!isValidNipFormat(nip)) return false;
    const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += weights[i] * Number(nip[i]);
    const checksum = sum % 11;
    if (checksum === 10) return false;
    return checksum === Number(nip[9]);
}

export function isValidRegonFormat(regon: string): boolean {
    return /^\d{9}$/.test(regon) || /^\d{14}$/.test(regon);
}

/**
 * Suma kontrolna REGON-9: wagi 8,9,2,3,4,5,6,7, mod 11 (wynik 10 -> 0).
 * REGON-14 (jednostki lokalne) ma wlasna, rzadziej uzywana sume kontrolna -
 * tu sprawdzamy tylko format, nie odrzucamy poprawnych 14-cyfrowych numerow
 * przez brak walidacji, ktorej i tak wiekszosc zrodel nie publikuje pewnie.
 */
export function isValidRegonChecksum(regon: string): boolean {
    if (!/^\d{9}$/.test(regon)) return /^\d{14}$/.test(regon);
    const weights = [8, 9, 2, 3, 4, 5, 6, 7];
    let sum = 0;
    for (let i = 0; i < 8; i++) sum += weights[i] * Number(regon[i]);
    let checksum = sum % 11;
    if (checksum === 10) checksum = 0;
    return checksum === Number(regon[8]);
}

export function isValidBankAccountFormat(acc: string): boolean {
    return /^\d{26}$/.test(acc);
}

/**
 * Suma kontrolna NRB (= IBAN PL bez prefiksu): cyfry 3-26 + "2521" ("PL" -> 25,21) + cyfry 1-2,
 * mod 97 == 1. Liczona lokalnie, zeby literowka w numerze z faktury nie zuzywala slotu
 * z dziennego limitu MF (MF i tak odrzuci ja kodem WL-111).
 */
export function isValidNrbChecksum(acc: string): boolean {
    if (!isValidBankAccountFormat(acc)) return false;
    const rearranged = acc.slice(2) + "2521" + acc.slice(0, 2);
    let rem = 0;
    for (const ch of rearranged) rem = (rem * 10 + Number(ch)) % 97;
    return rem === 1;
}

/**
 * YYYY-MM-DD i data RZECZYWISCIE istniejaca. Do 1.0.0 wystarczal `Date.parse`, ktory
 * przepuszczal np. 2026-02-31 (V8 przewija na 3 marca) - MF dostawal nieistniejaca date.
 */
export function isValidDateFormat(d: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const t = Date.parse(`${d}T00:00:00Z`);
    if (Number.isNaN(t)) return false;
    return new Date(t).toISOString().slice(0, 10) === d;
}

/**
 * Dzisiejsza data w strefie Europe/Warsaw (YYYY-MM-DD). Wykaz MF i jego limity dzienne
 * dzialaja wg czasu polskiego; do 1.0.0 bylo UTC, wiec miedzy 00:00 a 01:00/02:00 czasu
 * polskiego serwer pytal o WCZORAJ i resetowal lokalny budzet o zlej godzinie.
 */
export function todayISO(now: Date = new Date()): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/Warsaw",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Czy data (YYYY-MM-DD) jest pozniejsza niz dzis w Polsce - MF nie odpowiada na daty przyszle. */
export function isFutureDate(d: string, now: Date = new Date()): boolean {
    return d > todayISO(now);
}
