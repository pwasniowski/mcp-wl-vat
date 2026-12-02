/** Osoba/podmiot z list `representatives`, `authorizedClerks`, `partners` (API MF, EntityPerson). */
export interface WlEntityPerson {
    companyName?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    nip?: string | null;
    pesel?: string | null;
}
export interface WlSubject {
    name: string;
    nip: string;
    statusVat: string;
    regon?: string | null;
    pesel?: string | null;
    krs?: string | null;
    residenceAddress?: string | null;
    workingAddress?: string | null;
    registrationLegalDate?: string | null;
    registrationDenialDate?: string | null;
    registrationDenialBasis?: string | null;
    removalDate?: string | null;
    removalBasis?: string | null;
    restorationDate?: string | null;
    restorationBasis?: string | null;
    accountNumbers?: string[] | null;
    hasVirtualAccounts?: boolean | null;
    representatives?: WlEntityPerson[] | null;
    authorizedClerks?: WlEntityPerson[] | null;
    partners?: WlEntityPerson[] | null;
}
export interface Citation {
    title: string;
    url: string;
    nip?: string;
    regon?: string;
    krs?: string;
    status_vat?: string;
    checked_date?: string;
    request_id?: string;
    accounts_total?: number;
}
/** Domyslna i maksymalna liczba rachunkow wypisywanych w tekscie (duze spolki maja ich 250+). */
export declare const DEFAULT_MAX_ACCOUNTS = 10;
export declare const MAX_MAX_ACCOUNTS = 500;
export interface FormatOptions {
    /** Ile rachunkow wypisac (0 = tylko liczba). Domyslnie DEFAULT_MAX_ACCOUNTS. */
    maxAccounts?: number;
    /** Rachunek, o ktory pytano (search_bank_account) - zawsze wypisany jako pierwszy. */
    highlightAccount?: string;
}
export declare function buildSubjectCitation(subject: WlSubject, checkedDate: string, requestId: string): Citation;
/** Rachunki: liczba wszystkich + co najwyzej `max` pierwszych (pytany rachunek zawsze pierwszy). */
export declare function formatAccounts(accounts: string[] | null | undefined, max?: number, highlight?: string): {
    text: string;
    listed: string[];
    total: number;
};
/**
 * Listy osob z wykazu: `representatives` (osoby reprezentujace), `authorizedClerks` (prokurenci),
 * `partners` (wspolnicy). Do 1.0.0 czytane bylo tylko `representatives` i tylko imie/nazwisko
 * (podmiot bedacy osoba prawna = `companyName` dawal pusty wpis), a pusta lista i brak pola
 * wychodzily jako to samo "brak danych".
 */
export declare function formatPersons(label: string, list: WlEntityPerson[] | null | undefined): string;
export declare function formatSubject(subject: WlSubject, requestId: string, requestDateTime: string, checkedDate: string, opts?: FormatOptions): string;
/** Komunikat bledu MF z ciala odpowiedzi (`{ code: "WL-113", message: "..." }`); null gdy brak. */
export declare function parseMfError(body: string): {
    code?: string;
    message?: string;
} | null;
/**
 * Wykrywanie bledu WL-111 ("Nieprawidlowy numer konta bankowego") - potwierdzone
 * NA ZYWO w praktyce (2026-08-05): MF sprawdza sume kontrolna NRB po swojej
 * stronie i odrzuca zmyslone/bledne numery tym kodem, NIEZALEZNIE od tego, ze
 * maja poprawna dlugosc 26 cyfr. Ten serwer nie implementuje sam sumy kontrolnej
 * NRB (mod 97 ze skomplikowanym formatowaniem liter PL) - polega na tym, ze
 * MF i tak to sprawdzi, i tylko czytelnie etykietuje jej odpowiedz.
 */
export declare function looksLikeInvalidAccountMessage(message: string): boolean;
/**
 * Wykrywanie komunikatu o wyczerpanym dziennym limicie. UWAGA: dokladny
 * format bledu MF (kod "WL-191" wg wpisow na forach branzowych) NIE zostal
 * zweryfikowany na zywym API w tym repo - sandbox, w ktorym to pisze, nie ma
 * dostepu do wl-api.mf.gov.pl. To wykrywanie dzialaj na zasadzie dopasowania
 * frazy "limit" + "dob./dzien/wyczerpan" w tekscie bledu, nie na sztywnym
 * kodzie. Po pierwszym prawdziwym teście (`npm run smoke` na Twoim
 * komputerze) - jesli MF zwraca inny format, popraw ten regex.
 */
export declare function looksLikeDailyLimitError(message: string): boolean;
//# sourceMappingURL=format.d.ts.map