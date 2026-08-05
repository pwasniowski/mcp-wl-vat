// Walidacja identyfikatorow polskich podmiotow - z sumami kontrolnymi, nie
// tylko dlugoscia. Zlapanie literowki PRZED wyslaniem zapytania do MF chroni
// dzienny limit (100 zapytan search / 5000 check) - kazde zapytanie z blednym
// NIP-em to zmarnowany slot z tego limitu.

export function normalizeDigits(s: string): string {
    return s.replace(/[\s-]/g, "");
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

export function isValidDateFormat(d: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const t = Date.parse(d);
    return !Number.isNaN(t);
}

export function todayISO(): string {
    return new Date().toISOString().slice(0, 10);
}
