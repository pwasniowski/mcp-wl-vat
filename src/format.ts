// Formatowanie odpowiedzi tekstowych i structuredContent.citations - ten sam
// kontrakt co reszta fleetu (saos/krs/nsa/isap/eu-sparql): title, url,
// + pola specyficzne dla domeny.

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

const WL_SEARCH_URL = "https://www.podatki.gov.pl/wykaz-podatnikow-vat-wyszukiwarka/";

/** Domyslna i maksymalna liczba rachunkow wypisywanych w tekscie (duze spolki maja ich 250+). */
export const DEFAULT_MAX_ACCOUNTS = 10;
export const MAX_MAX_ACCOUNTS = 500;

export interface FormatOptions {
    /** Ile rachunkow wypisac (0 = tylko liczba). Domyslnie DEFAULT_MAX_ACCOUNTS. */
    maxAccounts?: number;
    /** Rachunek, o ktory pytano (search_bank_account) - zawsze wypisany jako pierwszy. */
    highlightAccount?: string;
}

function str(v: unknown): string | undefined {
    return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

export function buildSubjectCitation(
    subject: WlSubject,
    checkedDate: string,
    requestId: string,
): Citation {
    const c: Citation = {
        title: str(subject.name) ?? `NIP ${subject.nip}`,
        url: WL_SEARCH_URL,
        nip: subject.nip,
        status_vat: subject.statusVat,
        checked_date: checkedDate,
        request_id: requestId,
        accounts_total: Array.isArray(subject.accountNumbers) ? subject.accountNumbers.length : 0,
    };
    if (str(subject.regon)) c.regon = str(subject.regon);
    if (str(subject.krs)) c.krs = str(subject.krs);
    return c;
}

/** Rachunki: liczba wszystkich + co najwyzej `max` pierwszych (pytany rachunek zawsze pierwszy). */
export function formatAccounts(
    accounts: string[] | null | undefined,
    max: number = DEFAULT_MAX_ACCOUNTS,
    highlight?: string,
): { text: string; listed: string[]; total: number } {
    const all = Array.isArray(accounts) ? accounts.filter((a) => typeof a === "string") : [];
    const total = all.length;
    if (total === 0) return { text: "brak zarejestrowanych (0)", listed: [], total };
    const ordered =
        highlight && all.includes(highlight) ? [highlight, ...all.filter((a) => a !== highlight)] : all;
    const listed = ordered.slice(0, Math.max(0, max));
    const lines = [`${total} ${total === 1 ? "rachunek" : "rachunkow"} w wykazie`];
    for (const a of listed) lines.push(`  - ${a}${a === highlight ? "  <- pytany rachunek" : ""}`);
    if (listed.length < total) {
        lines.push(
            `  ... pokazano ${listed.length} z ${total}. Aby sprawdzic KONKRETNY rachunek uzyj ` +
                "`check_nip_bank_account` (limit 5000/dzien); pelna liste: parametr `max_accounts` " +
                `(do ${MAX_MAX_ACCOUNTS}).`,
        );
    }
    return { text: lines.join("\n"), listed, total };
}

function osoba(p: WlEntityPerson): string {
    const nazwa =
        str(p.companyName) ??
        ([str(p.firstName), str(p.lastName)].filter(Boolean).join(" ") || "(brak imienia i nazwiska)");
    const id = [str(p.nip) && `NIP ${str(p.nip)}`, str(p.pesel) && `PESEL ${str(p.pesel)}`].filter(Boolean);
    return id.length ? `${nazwa} (${id.join(", ")})` : nazwa;
}

/**
 * Listy osob z wykazu: `representatives` (osoby reprezentujace), `authorizedClerks` (prokurenci),
 * `partners` (wspolnicy). Do 1.0.0 czytane bylo tylko `representatives` i tylko imie/nazwisko
 * (podmiot bedacy osoba prawna = `companyName` dawal pusty wpis), a pusta lista i brak pola
 * wychodzily jako to samo "brak danych".
 */
export function formatPersons(label: string, list: WlEntityPerson[] | null | undefined): string {
    const head = `${label.padEnd(18)}: `;
    if (list === undefined || list === null) return `${head}brak danych (pole nieobecne w odpowiedzi MF)`;
    if (!Array.isArray(list)) return `${head}brak danych (nieoczekiwany format odpowiedzi MF)`;
    if (list.length === 0) {
        return (
            `${head}pusta lista w wykazie MF (MF czesto nie publikuje tych danych, zwlaszcza dla ` +
            "duzych spolek - to NIE oznacza ich braku; aktualny sklad organow: KRS, np. mcp-krs `get_board`)"
        );
    }
    return `${head}${list.length}\n` + list.map((p) => `  - ${osoba(p ?? {})}`).join("\n");
}

export function formatSubject(
    subject: WlSubject,
    requestId: string,
    requestDateTime: string,
    checkedDate: string,
    opts: FormatOptions = {},
): string {
    const acc = formatAccounts(subject.accountNumbers, opts.maxAccounts ?? DEFAULT_MAX_ACCOUNTS, opts.highlightAccount);
    const v = (x: unknown, brak = "brak") => str(x) ?? brak;
    const zPodstawa = (data: unknown, podstawa: unknown) =>
        str(data) ? `${str(data)}${str(podstawa) ? ` (podstawa: ${str(podstawa)})` : ""}` : "-";

    return `=== PODATNIK VAT (Wykaz MF) ===

Nazwa       : ${v(subject.name, "brak danych")}
NIP         : ${v(subject.nip, "brak danych")}
Status VAT  : ${v(subject.statusVat, "brak danych")}
REGON       : ${v(subject.regon)}
KRS         : ${v(subject.krs)}
Adres siedziby    : ${v(subject.residenceAddress)}
Adres dzialalnosci: ${v(subject.workingAddress)}
Data rejestracji  : ${v(subject.registrationLegalDate)}
Data odmowy rej.  : ${zPodstawa(subject.registrationDenialDate, subject.registrationDenialBasis)}
Data wykreślenia  : ${zPodstawa(subject.removalDate, subject.removalBasis)}
Data przywrócenia : ${zPodstawa(subject.restorationDate, subject.restorationBasis)}
Konta wirtualne   : ${subject.hasVirtualAccounts ? "tak" : "nie"}
Rachunki bankowe  : ${acc.text}
${formatPersons("Reprezentanci", subject.representatives)}
${formatPersons("Prokurenci", subject.authorizedClerks)}
${formatPersons("Wspolnicy", subject.partners)}

Sprawdzono na dzień: ${checkedDate}
Request ID: ${requestId} | ${requestDateTime}
Wyszukiwarka: ${WL_SEARCH_URL}`;
}

/** Komunikat bledu MF z ciala odpowiedzi (`{ code: "WL-113", message: "..." }`); null gdy brak. */
export function parseMfError(body: string): { code?: string; message?: string } | null {
    try {
        const j = JSON.parse(body) as Record<string, unknown>;
        if (j && typeof j === "object" && (typeof j.code === "string" || typeof j.message === "string")) {
            return {
                code: typeof j.code === "string" ? j.code : undefined,
                message: typeof j.message === "string" ? j.message : undefined,
            };
        }
    } catch {
        // nie JSON
    }
    return null;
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
