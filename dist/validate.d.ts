export declare function normalizeDigits(s: string): string;
/** NIP: usuwa spacje/myslniki i opcjonalny prefiks "PL" (format NIP UE). */
export declare function normalizeNip(s: string): string;
/** Rachunek: usuwa spacje/myslniki i opcjonalny prefiks "PL" (format IBAN) - MF przyjmuje 26 cyfr NRB. */
export declare function normalizeAccount(s: string): string;
export declare function isValidNipFormat(nip: string): boolean;
/**
 * Suma kontrolna NIP: wagi 6,5,7,2,3,4,5,6,7 dla pierwszych 9 cyfr, mod 11.
 * Wynik 10 = NIP niepoprawny strukturalnie (nie istnieje taki numer).
 */
export declare function isValidNipChecksum(nip: string): boolean;
export declare function isValidRegonFormat(regon: string): boolean;
/**
 * Suma kontrolna REGON-9: wagi 8,9,2,3,4,5,6,7, mod 11 (wynik 10 -> 0).
 * REGON-14 (jednostki lokalne) ma wlasna, rzadziej uzywana sume kontrolna -
 * tu sprawdzamy tylko format, nie odrzucamy poprawnych 14-cyfrowych numerow
 * przez brak walidacji, ktorej i tak wiekszosc zrodel nie publikuje pewnie.
 */
export declare function isValidRegonChecksum(regon: string): boolean;
export declare function isValidBankAccountFormat(acc: string): boolean;
/**
 * Suma kontrolna NRB (= IBAN PL bez prefiksu): cyfry 3-26 + "2521" ("PL" -> 25,21) + cyfry 1-2,
 * mod 97 == 1. Liczona lokalnie, zeby literowka w numerze z faktury nie zuzywala slotu
 * z dziennego limitu MF (MF i tak odrzuci ja kodem WL-111).
 */
export declare function isValidNrbChecksum(acc: string): boolean;
/**
 * YYYY-MM-DD i data RZECZYWISCIE istniejaca. Do 1.0.0 wystarczal `Date.parse`, ktory
 * przepuszczal np. 2026-02-31 (V8 przewija na 3 marca) - MF dostawal nieistniejaca date.
 */
export declare function isValidDateFormat(d: string): boolean;
/**
 * Dzisiejsza data w strefie Europe/Warsaw (YYYY-MM-DD). Wykaz MF i jego limity dzienne
 * dzialaja wg czasu polskiego; do 1.0.0 bylo UTC, wiec miedzy 00:00 a 01:00/02:00 czasu
 * polskiego serwer pytal o WCZORAJ i resetowal lokalny budzet o zlej godzinie.
 */
export declare function todayISO(now?: Date): string;
/** Czy data (YYYY-MM-DD) jest pozniejsza niz dzis w Polsce - MF nie odpowiada na daty przyszle. */
export declare function isFutureDate(d: string, now?: Date): boolean;
//# sourceMappingURL=validate.d.ts.map