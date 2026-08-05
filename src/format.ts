// Formatowanie odpowiedzi tekstowych i structuredContent.citations - ten sam
// kontrakt co reszta fleetu (saos/krs/nsa/isap/eu-sparql): title, url,
// + pola specyficzne dla domeny.

export interface WlSubject {
    name: string;
    nip: string;
    statusVat: string;
    regon?: string;
    pesel?: string;
    krs?: string;
    residenceAddress?: string;
    workingAddress?: string;
    registrationLegalDate?: string;
    registrationDenialDate?: string;
    removalDate?: string;
    restorationDate?: string;
    accountNumbers?: string[];
    hasVirtualAccounts?: boolean;
    representatives?: Array<{ firstName?: string; lastName?: string; nip?: string; companyName?: string }>;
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
}

const WL_SEARCH_URL = "https://www.podatki.gov.pl/wykaz-podatnikow-vat-wyszukiwarka/";

export function buildSubjectCitation(
    subject: WlSubject,
    checkedDate: string,
    requestId: string,
): Citation {
    return {
        title: subject.name,
        url: WL_SEARCH_URL,
        nip: subject.nip,
        regon: subject.regon,
        krs: subject.krs,
        status_vat: subject.statusVat,
        checked_date: checkedDate,
        request_id: requestId,
    };
}

export function formatSubject(
    subject: WlSubject,
    requestId: string,
    requestDateTime: string,
    checkedDate: string,
): string {
    const accounts = subject.accountNumbers?.length
        ? subject.accountNumbers.join(", ")
        : "brak zarejestrowanych";
    const reps = subject.representatives?.length
        ? subject.representatives
              .map((r) => `${r.firstName ?? ""} ${r.lastName ?? ""}`.trim() + (r.nip ? ` (NIP ${r.nip})` : ""))
              .join("; ")
        : "brak danych";

    return `=== PODATNIK VAT (Wykaz MF) ===

Nazwa       : ${subject.name}
NIP         : ${subject.nip}
Status VAT  : ${subject.statusVat}
REGON       : ${subject.regon ?? "brak"}
KRS         : ${subject.krs ?? "brak"}
Adres       : ${subject.residenceAddress ?? subject.workingAddress ?? "brak"}
Data rejestracji  : ${subject.registrationLegalDate ?? "brak"}
Data odmowy rej.  : ${subject.registrationDenialDate ?? "-"}
Data wykreślenia  : ${subject.removalDate ?? "-"}
Data przywrócenia : ${subject.restorationDate ?? "-"}
Rachunki bankowe  : ${accounts}
Konta wirtualne   : ${subject.hasVirtualAccounts ? "tak" : "nie"}
Reprezentanci     : ${reps}

Sprawdzono na dzień: ${checkedDate}
Request ID: ${requestId} | ${requestDateTime}
Wyszukiwarka: ${WL_SEARCH_URL}`;
}

/**
 * Wykrywanie bledu WL-111 ("Nieprawidlowy numer konta bankowego") - potwierdzone
 * NA ZYWO w praktyce (2026-08-05): MF sprawdza sume kontrolna NRB po swojej
 * stronie i odrzuca zmyslone/bledne numery tym kodem, NIEZALEZNIE od tego, ze
 * maja poprawna dlugosc 26 cyfr. Ten serwer nie implementuje sam sumy kontrolnej
 * NRB (mod 97 ze skomplikowanym formatowaniem liter PL) - polega na tym, ze
 * MF i tak to sprawdzi, i tylko czytelnie etykietuje jej odpowiedz.
 */
export function looksLikeInvalidAccountMessage(message: string): boolean {
    return /WL-111/i.test(message) || /nieprawid[lł]owy numer (konta|rachunku)/i.test(message);
}

/**
 * Wykrywanie komunikatu o wyczerpanym dziennym limicie. UWAGA: dokladny
 * format bledu MF (kod "WL-191" wg wpisow na forach branzowych) NIE zostal
 * zweryfikowany na zywym API w tym repo - sandbox, w ktorym to pisze, nie ma
 * dostepu do wl-api.mf.gov.pl. To wykrywanie dzialaj na zasadzie dopasowania
 * frazy "limit" + "dob./dzien/wyczerpan" w tekscie bledu, nie na sztywnym
 * kodzie. Po pierwszym prawdziwym teście (`npm run smoke` na Twoim
 * komputerze) - jesli MF zwraca inny format, popraw ten regex.
 */
export function looksLikeDailyLimitError(message: string): boolean {
    return /limit/i.test(message) && /(dob[ae]|dzień|dzien|wyczerpan|exceeded|quota)/i.test(message);
}
