#!/usr/bin/env node
// MCP server - polska biala lista podatnikow VAT (Wykaz Podatnikow VAT) przez
// oficjalne, bezplatne API Ministerstwa Finansow.
//
// Endpoint: https://wl-api.mf.gov.pl
// Dokumentacja: https://www.gov.pl/web/kas/api-wykazu-podatnikow-vat
//
// Tooly:
//   - search_nip            - status VAT + dane podmiotu po NIP
//   - search_regon          - status VAT + dane podmiotu po REGON
//   - search_bank_account   - jakie podmioty maja przypisany dany rachunek
//   - check_nip_bank_account - czy KONKRETNY rachunek jest przypisany do KONKRETNEGO NIP
//
// structuredContent.citations:
//   { title, url, nip, regon, krs, status_vat, checked_date, request_id }
//
// WAZNE - limity dzienne (oficjalne, gov.pl, stan na 2025-01-01):
//   - metoda "search" (search_nip/search_regon/search_bank_account): 100 zapytan/dzien
//     z jednego IP, kazde o max 30 podmiotow jednoczesnie.
//   - metoda "check" (check_nip_bank_account): do 5000 podmiotow/dzien.
//   - po przekroczeniu: blokada calego adresu IP do polnocy - obejmuje TEZ
//     ludzka wyszukiwarke na podatki.gov.pl. Jesli biuro wychodzi do sieci
//     jednym IP, to jest limit calej firmy, nie jednej osoby.
//   Ten serwer prowadzi WLASNY, lokalny licznik (w pamieci, per-proces) i
//   odmawia wykonania zapytania PRZED wyczerpaniem oficjalnego limitu, zamiast
//   czekac na blokade ze strony MF. Licznik resetuje sie o polnocy i NIE jest
//   trwaly (restart procesu = restart licznika) - to siec bezpieczenstwa, nie
//   ksiegowość zapytan.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    CallToolRequestSchema,
    ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
    normalizeDigits,
    normalizeNip,
    normalizeAccount,
    isValidNipFormat,
    isValidNipChecksum,
    isValidRegonFormat,
    isValidRegonChecksum,
    isValidBankAccountFormat,
    isValidNrbChecksum,
    isValidDateFormat,
    isFutureDate,
    todayISO,
} from "./validate.js";
import {
    buildSubjectCitation,
    formatSubject,
    formatAccounts,
    parseMfError,
    looksLikeDailyLimitError,
    looksLikeInvalidAccountMessage,
    DEFAULT_MAX_ACCOUNTS,
    MAX_MAX_ACCOUNTS,
    type WlSubject,
} from "./format.js";

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

// WL_BASE_URL nadpisuje zrodlo - wylacznie testy offline na lokalnej atrapie API MF.
const BASE_URL = (process.env.WL_BASE_URL ?? "https://wl-api.mf.gov.pl").replace(/\/+$/, "");
const HTTP_TIMEOUT_MS = 30000;
const DEFAULT_USER_AGENT = "mcp-wl-vat/1.1 (Legal Link, +https://github.com/pwasniowski/mcp-wl-vat)";

interface WlApiEnvelope<T> {
    result: T;
}
interface WlSubjectResult {
    subject: WlSubject | null;
    requestId: string;
    requestDateTime: string;
}
interface WlSubjectListResult {
    subjects: WlSubject[];
    requestId: string;
    requestDateTime: string;
}
interface WlAccountCheckResult {
    accountAssigned: "TAK" | "NIE";
    requestId: string;
    requestDateTime: string;
}

class UpstreamError extends Error {
    constructor(
        message: string,
        public readonly isRateLimit: boolean,
        public readonly isInvalidAccount: boolean = false,
    ) {
        super(message);
    }
}

async function apiGet<T>(path: string): Promise<T> {
    const url = `${BASE_URL}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            method: "GET",
            headers: {
                "User-Agent": DEFAULT_USER_AGENT,
                Accept: "application/json",
            },
            signal: controller.signal,
        });
        const bodyText = await res.text();
        if (!res.ok) {
            // MF czasem zwraca blad jako JSON z polami code/message nawet przy
            // nie-2xx. Sprobuj go odczytac, ale nie polegaj na konkretnym
            // ksztalcie - patrz komentarz przy looksLikeDailyLimitError.
            // Czytelny komunikat MF (`{code: "WL-1xx", message}`) zamiast surowego JSON-a.
            const mf = parseMfError(bodyText);
            const opis = mf ? [mf.code, mf.message].filter(Boolean).join(": ") : bodyText.slice(0, 300);
            throw new UpstreamError(
                `HTTP ${res.status} ${res.statusText}: ${opis}`,
                looksLikeDailyLimitError(bodyText),
                looksLikeInvalidAccountMessage(bodyText),
            );
        }
        // Nawet przy 200 OK niektore wdrozenia tego typu API sygnalizuja limit
        // lub WL-111 w tresci - sprawdzamy tekstowo tak samo.
        if (looksLikeDailyLimitError(bodyText)) {
            throw new UpstreamError(bodyText.slice(0, 300), true);
        }
        if (looksLikeInvalidAccountMessage(bodyText)) {
            throw new UpstreamError(bodyText.slice(0, 300), false, true);
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(bodyText);
        } catch {
            throw new UpstreamError(`MF oddalo odpowiedz, ktora nie jest JSON-em: ${bodyText.slice(0, 120)}`, false);
        }
        const result = (parsed as { result?: unknown } | null)?.result;
        if (!result || typeof result !== "object") {
            throw new UpstreamError("MF oddalo JSON bez obiektu 'result' (zmiana kontraktu API?)", false);
        }
        return parsed as T;
    } finally {
        clearTimeout(timer);
    }
}

// ---------------------------------------------------------------------------
// Lokalny "budzet" dzienny - siec bezpieczenstwa przed zablokowaniem IP biura.
// ---------------------------------------------------------------------------

const SOFT_SEARCH_LIMIT = 90; // oficjalny limit: 100/dzien
const SOFT_CHECK_LIMIT = 4800; // oficjalny limit: 5000/dzien

let budgetDate = todayISO();
let searchCallsToday = 0;
let checkCallsToday = 0;

function rolloverBudgetIfNewDay(): void {
    const today = todayISO();
    if (today !== budgetDate) {
        budgetDate = today;
        searchCallsToday = 0;
        checkCallsToday = 0;
    }
}

function consumeSearchBudget(): { ok: true } | { ok: false; message: string } {
    rolloverBudgetIfNewDay();
    if (searchCallsToday >= SOFT_SEARCH_LIMIT) {
        return {
            ok: false,
            message:
                `Lokalny budzet zapytan typu "search" na dzien ${budgetDate} wyczerpany ` +
                `(${SOFT_SEARCH_LIMIT} - margines pod oficjalny limit MF 100/dzien z jednego IP). ` +
                `Blokuje to zapytanie ZANIM Ministerstwo zablokuje caly adres IP biura do polnocy. ` +
                `Sprobuj po polnocy albo skorzystaj z check_nip_bank_account, jesli sprawdzasz konkretny rachunek.`,
        };
    }
    searchCallsToday += 1;
    return { ok: true };
}

function consumeCheckBudget(): { ok: true } | { ok: false; message: string } {
    rolloverBudgetIfNewDay();
    if (checkCallsToday >= SOFT_CHECK_LIMIT) {
        return {
            ok: false,
            message:
                `Lokalny budzet zapytan typu "check" na dzien ${budgetDate} wyczerpany ` +
                `(${SOFT_CHECK_LIMIT} - margines pod oficjalny limit MF 5000/dzien z jednego IP). ` +
                `Sprobuj po polnocy.`,
        };
    }
    checkCallsToday += 1;
    return { ok: true };
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

const READ_ONLY_ANNOTATIONS = {
    readOnlyHint: true,
    idempotentHint: true,
    destructiveHint: false,
    openWorldHint: true, // upstream wl-api.mf.gov.pl
} as const;

const TOOLS = [
    {
        name: "search_nip",
        annotations: READ_ONLY_ANNOTATIONS,
        description:
            "Sprawdza podmiot w Wykazie Podatnikow VAT (biala lista) po numerze NIP. " +
            "Zwraca status VAT (czynny/zwolniony/niezarejestrowany), nazwe, REGON, KRS, " +
            "adres, daty rejestracji/wykreslenia, reprezentantow/prokurentow/wspolnikow oraz " +
            "rachunki bankowe (laczna liczba + max `max_accounts` pozycji, domyslnie 10). " +
            "Liczy sie do dziennego limitu metody `search` (100/dzien z jednego IP). " +
            "Bledy: `invalid_nip`, `invalid_date`, `invalid_arg`, `not_found`, `rate_limit_daily`, `upstream_error`.",
        inputSchema: {
            type: "object",
            properties: {
                nip: {
                    type: "string",
                    description: "NIP (10 cyfr, myslniki opcjonalne).",
                },
                date: {
                    type: "string",
                    description: "Data weryfikacji YYYY-MM-DD. Domyslnie dzisiaj (Europe/Warsaw).",
                },
                max_accounts: {
                    type: "integer",
                    minimum: 0,
                    maximum: 500,
                    description:
                        "Ile rachunkow bankowych wypisac (domyslnie 10; 0 = tylko liczba). Duze spolki maja ich 250+ - " +
                        "zawsze podawana jest laczna liczba; konkretny rachunek sprawdzaj przez `check_nip_bank_account`.",
                },
            },
            required: ["nip"],
        },
    },
    {
        name: "search_regon",
        annotations: READ_ONLY_ANNOTATIONS,
        description:
            "Jak `search_nip`, ale wyszukiwanie po numerze REGON (9 lub 14 cyfr) - " +
            "przydatne, gdy znasz REGON klienta/kontrahenta, a nie NIP. " +
            "Liczy sie do tego samego dziennego limitu metody `search`. " +
            "Bledy: `invalid_regon`, `invalid_date`, `invalid_arg`, `not_found`, `rate_limit_daily`, `upstream_error`.",
        inputSchema: {
            type: "object",
            properties: {
                regon: {
                    type: "string",
                    description: "REGON (9 lub 14 cyfr).",
                },
                date: {
                    type: "string",
                    description: "Data weryfikacji YYYY-MM-DD. Domyslnie dzisiaj (Europe/Warsaw).",
                },
                max_accounts: {
                    type: "integer",
                    minimum: 0,
                    maximum: 500,
                    description:
                        "Ile rachunkow bankowych wypisac (domyslnie 10; 0 = tylko liczba). Duze spolki maja ich 250+ - " +
                        "zawsze podawana jest laczna liczba; konkretny rachunek sprawdzaj przez `check_nip_bank_account`.",
                },
            },
            required: ["regon"],
        },
    },
    {
        name: "search_bank_account",
        annotations: READ_ONLY_ANNOTATIONS,
        description:
            "Znajduje podmiot(y), do ktorych przypisany jest dany rachunek bankowy " +
            "(26 cyfr NRB; spacje i prefiks 'PL' sa usuwane, suma kontrolna sprawdzana lokalnie). Przydatne, gdy masz numer " +
            "konta z faktury i chcesz sprawdzic, czy zgadza sie z bialla lista PRZED " +
            "przelewem (transakcje >15 000 zl na konto poza wykazem = brak KUP + " +
            "odpowiedzialnosc solidarna VAT). Liczy sie do limitu metody `search`. " +
            "Bledy: `invalid_bank_account`, `invalid_date`, `invalid_arg`, `not_found`, `rate_limit_daily`, `upstream_error`.",
        inputSchema: {
            type: "object",
            properties: {
                bank_account: {
                    type: "string",
                    description: "Numer rachunku bankowego, 26 cyfr, bez spacji/myslnikow/prefiksu PL.",
                },
                date: {
                    type: "string",
                    description: "Data weryfikacji YYYY-MM-DD. Domyslnie dzisiaj (Europe/Warsaw).",
                },
                max_accounts: {
                    type: "integer",
                    minimum: 0,
                    maximum: 500,
                    description:
                        "Ile rachunkow bankowych wypisac (domyslnie 10; 0 = tylko liczba). Duze spolki maja ich 250+ - " +
                        "zawsze podawana jest laczna liczba; konkretny rachunek sprawdzaj przez `check_nip_bank_account`.",
                },
            },
            required: ["bank_account"],
        },
    },
    {
        name: "check_nip_bank_account",
        annotations: READ_ONLY_ANNOTATIONS,
        description:
            "Szybkie sprawdzenie TAK/NIE: czy KONKRETNY rachunek bankowy jest przypisany " +
            "do KONKRETNEGO NIP-u. Metoda 'check' ma wyzszy dzienny limit (5000 vs 100) " +
            "niz 'search' - preferuj ten tool nad `search_bank_account`, jesli znasz " +
            "OBA identyfikatory (NIP i numer konta) i chcesz tylko potwierdzenia. " +
            "Bledy: `invalid_nip`, `invalid_bank_account`, `invalid_date`, `rate_limit_daily`, `upstream_error`.",
        inputSchema: {
            type: "object",
            properties: {
                nip: {
                    type: "string",
                    description: "NIP (10 cyfr, myslniki opcjonalne).",
                },
                bank_account: {
                    type: "string",
                    description: "Numer rachunku bankowego, 26 cyfr.",
                },
                date: {
                    type: "string",
                    description: "Data weryfikacji YYYY-MM-DD. Domyslnie dzisiaj (Europe/Warsaw).",
                },
            },
            required: ["nip", "bank_account"],
        },
    },
] as const;
const INSTRUCTIONS = `Ten serwer MCP udostepnia polska biala liste podatnikow VAT (Wykaz Podatnikow VAT) przez oficjalne, bezplatne API Ministerstwa Finansow (wl-api.mf.gov.pl). Zero kluczy API - dostep jest publiczny, ale LIMITOWANY.

## Kolejnosc wywolan

1. \`search_nip\` - masz NIP kontrahenta. Podstawowy tool do sprawdzenia statusu VAT.
2. \`search_regon\` - masz REGON, nie NIP.
3. \`search_bank_account\` - masz numer konta z faktury i chcesz wiedziec, czyj jest / czy jest na bialej liscie.
4. \`check_nip_bank_account\` - masz JUZ i NIP, i numer konta, i chcesz tylko potwierdzenia TAK/NIE. Preferuj ten tool nad \`search_bank_account\`, bo ma wyzszy dzienny limit.

## Twarde ograniczenia - limity dzienne (oficjalne, MF)

- Metoda \`search\` (\`search_nip\`, \`search_regon\`, \`search_bank_account\`): **100 zapytan/dzien** z jednego adresu IP.
- Metoda \`check\` (\`check_nip_bank_account\`): do **5000 podmiotow/dzien**.
- Po przekroczeniu: blokada CALEGO adresu IP do polnocy - jesli biuro wychodzi do sieci jednym IP, to jest limit calej firmy na resztę dnia, nie tylko Twojego zapytania.
- Ten serwer prowadzi wlasny, lokalny licznik (w pamieci procesu, nietrwaly) i sam odmawia wykonania zapytania z kodem \`rate_limit_daily\` ZANIM osiagnie oficjalny limit MF - to siatka bezpieczenstwa, nie zamiennik rozwagi. Restart serwera resetuje ten lokalny licznik do zera, więc nie chroni przed przekroczeniem realnego limitu MF, jeśli ktoś inny w biurze też pyta.
- NIE odpytuj w petli "na wszelki wypadek" - kazde zapytanie to zuzyty slot z bardzo waskiego budzetu dziennego.

## Walidacja PRZED wyslaniem zapytania

- NIP: 10 cyfr + suma kontrolna (wagi 6,5,7,2,3,4,5,6,7, mod 11). Zly NIP odrzucany lokalnie jako \`invalid_nip\`, bez zuzywania limitu dziennego.
- REGON: 9 lub 14 cyfr, suma kontrolna sprawdzana dla REGON-9.
- Rachunek bankowy: 26 cyfr (NRB) + suma kontrolna mod 97 liczona LOKALNIE; spacje, myslniki i prefiks PL sa usuwane.
- Data: YYYY-MM-DD, istniejaca data kalendarzowa, nie z przyszlosci; domyslnie dzisiaj wg czasu polskiego (Europe/Warsaw).

## Rachunki i osoby w wyniku

- Duze spolki maja w wykazie setki rachunkow. \`search_nip\` / \`search_regon\` / \`search_bank_account\` wypisuja laczna liczbe + najwyzej \`max_accounts\` pozycji (domyslnie 10). Nie podnos \`max_accounts\` bez potrzeby - do sprawdzenia konkretnego rachunku uzyj \`check_nip_bank_account\`.
- Reprezentanci (\`representatives\`), prokurenci (\`authorizedClerks\`) i wspolnicy (\`partners\`) z wykazu MF. "Pusta lista w wykazie" = MF nie opublikowal danych (czeste dla duzych spolek), NIE brak reprezentantow - sklad organow sprawdzaj w KRS.

## Iteracja po bledach

Tool zwraca \`isError: true\` + tekst z prefixem \`[code]\`. Kody:
- \`missing_arg\` - brakujacy wymagany parametr.
- \`invalid_arg\` - parametr spoza zakresu (np. \`max_accounts\` nie jest liczba calkowita 0-500).
- \`invalid_nip\` / \`invalid_regon\` / \`invalid_date\` - zly format lub suma kontrolna wykryta LOKALNIE (data: tez nieistniejaca albo przyszla). Nie wysylano zapytania do MF, limit dzienny nie zostal zuzyty.
- \`invalid_bank_account\` - dwa mozliwe momenty: (a) lokalnie: zla dlugosc (nie 26 cyfr) albo zla suma kontrolna NRB - limit nie zuzyty; (b) po stronie MF, kod WL-111 (siatka bezpieczenstwa, gdyby MF odrzucil numer, ktory przeszedl walidacje lokalna) - wtedy zapytanie JUZ zuzylo slot z limitu.
- \`not_found\` - podmiot nie istnieje w wykazie na podana date (subject=null w odpowiedzi MF). To NIE znaczy "nieaktywny podatnik VAT" - moze nie byc go w rejestrze wcale (np. osoba fizyczna nieprowadzaca dzialalnosci).
- \`rate_limit_daily\` - lokalny budzet (search_nip/regon/bank_account) LUB realny limit MF zostal wyczerpany. Nie retry'uj w tej samej sesji - poczekaj do polnocy.
- \`upstream_error\` - inny blad komunikacji z MF (timeout, 5xx, format odpowiedzi). Retry raz przed surface do uzytkownika.

## Styl odpowiedzi

- Zawsze podawaj date sprawdzenia i \`requestId\` - to jest dowod wykonania weryfikacji "w dobrej wierze" wymagany przy sporach o dochowanie nalezytej starannosci (np. przy platnosciach >15 000 zl).
- Cytuj status: "NIP 1234567890 (XYZ sp. z o.o.) - podatnik VAT czynny, sprawdzono 2026-08-05".
- NIE wymyslaj statusu VAT ani danych podmiotu - wszystko z \`structuredContent.citations\`.`;

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

type ErrorCode =
    | "missing_arg"
    | "invalid_arg"
    | "invalid_nip"
    | "invalid_regon"
    | "invalid_bank_account"
    | "invalid_date"
    | "not_found"
    | "rate_limit_daily"
    | "upstream_error";

function errorResult(text: string, code: ErrorCode) {
    return {
        content: [{ type: "text" as const, text: `[${code}] ${text}` }],
        structuredContent: { error_code: code },
        isError: true,
    };
}

function dateOrToday(args: Record<string, unknown>): { date: string } | { error: ReturnType<typeof errorResult> } {
    if (args.date === undefined || args.date === null || args.date === "") return { date: todayISO() };
    if (typeof args.date !== "string" || !isValidDateFormat(args.date.trim())) {
        return {
            error: errorResult(
                "parametr 'date' musi byc istniejaca data w formacie YYYY-MM-DD.",
                "invalid_date",
            ),
        };
    }
    const date = args.date.trim();
    if (isFutureDate(date)) {
        return {
            error: errorResult(
                `data ${date} jest z przyszlosci (dzis w Polsce: ${todayISO()}); wykaz MF nie odpowiada na daty przyszle.`,
                "invalid_date",
            ),
        };
    }
    return { date };
}

function maxAccountsArg(
    args: Record<string, unknown>,
): { max: number } | { error: ReturnType<typeof errorResult> } {
    const raw = args.max_accounts;
    if (raw === undefined || raw === null || raw === "") return { max: DEFAULT_MAX_ACCOUNTS };
    const n = typeof raw === "string" ? Number(raw) : raw;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_MAX_ACCOUNTS) {
        return {
            error: errorResult(
                `parametr 'max_accounts' musi byc liczba calkowita 0-${MAX_MAX_ACCOUNTS} (podano: ${String(raw)}).`,
                "invalid_arg",
            ),
        };
    }
    return { max: n };
}

function validateAccount(raw: unknown, account: string): ReturnType<typeof errorResult> | null {
    if (!isValidBankAccountFormat(account)) {
        return errorResult(
            `'${String(raw)}' nie jest poprawnym numerem rachunku (wymagane 26 cyfr NRB; prefiks PL i spacje sa usuwane).`,
            "invalid_bank_account",
        );
    }
    if (!isValidNrbChecksum(account)) {
        return errorResult(
            `'${String(raw)}' ma bledna sume kontrolna NRB (sprawdzone lokalnie - MF odrzucilby go kodem WL-111). ` +
                "Sprawdz, czy numer zostal poprawnie przepisany z faktury. Limit dzienny nie zostal zuzyty.",
            "invalid_bank_account",
        );
    }
    return null;
}

/** Skrot podmiotu do structuredContent: liczby zamiast pelnych list (kontekst modelu). */
function subjectSummary(subject: WlSubject, maxAccounts: number, highlight?: string) {
    const acc = formatAccounts(subject.accountNumbers, maxAccounts, highlight);
    const count = (l: unknown) => (Array.isArray(l) ? l.length : null);
    return {
        nip: subject.nip,
        accounts_total: acc.total,
        accounts_listed: acc.listed,
        representatives_count: count(subject.representatives),
        authorized_clerks_count: count(subject.authorizedClerks),
        partners_count: count(subject.partners),
    };
}

function subjectResult(
    subject: WlSubject,
    requestId: string,
    requestDateTime: string,
    date: string,
    maxAccounts: number,
) {
    return {
        content: [
            {
                type: "text" as const,
                text: formatSubject(subject, requestId, requestDateTime, date, { maxAccounts }),
            },
        ],
        structuredContent: {
            citations: [buildSubjectCitation(subject, date, requestId)],
            subject: subjectSummary(subject, maxAccounts),
        },
    };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleSearchNip(args: Record<string, unknown>) {
    if (typeof args.nip !== "string") {
        return errorResult("parametr 'nip' jest wymagany (10 cyfr).", "missing_arg");
    }
    const nip = normalizeNip(args.nip);
    if (!isValidNipChecksum(nip)) {
        return errorResult(
            `'${args.nip}' nie jest poprawnym NIP-em (zly format albo zla suma kontrolna).`,
            "invalid_nip",
        );
    }
    const dateResult = dateOrToday(args);
    if ("error" in dateResult) return dateResult.error;
    const { date } = dateResult;
    const maxResult = maxAccountsArg(args);
    if ("error" in maxResult) return maxResult.error;

    const budget = consumeSearchBudget();
    if (!budget.ok) return errorResult(budget.message, "rate_limit_daily");

    const data = await apiGet<WlApiEnvelope<WlSubjectResult>>(`/api/search/nip/${nip}?date=${date}`);
    const { subject, requestId, requestDateTime } = data.result;
    if (!subject) {
        return errorResult(`NIP ${nip} nie znaleziony w wykazie na dzien ${date}.`, "not_found");
    }
    return subjectResult(subject, requestId, requestDateTime, date, maxResult.max);
}

async function handleSearchRegon(args: Record<string, unknown>) {
    if (typeof args.regon !== "string") {
        return errorResult("parametr 'regon' jest wymagany (9 lub 14 cyfr).", "missing_arg");
    }
    const regon = normalizeDigits(args.regon);
    if (!isValidRegonFormat(regon) || !isValidRegonChecksum(regon)) {
        return errorResult(`'${args.regon}' nie jest poprawnym numerem REGON.`, "invalid_regon");
    }
    const dateResult = dateOrToday(args);
    if ("error" in dateResult) return dateResult.error;
    const { date } = dateResult;
    const maxResult = maxAccountsArg(args);
    if ("error" in maxResult) return maxResult.error;

    const budget = consumeSearchBudget();
    if (!budget.ok) return errorResult(budget.message, "rate_limit_daily");

    const data = await apiGet<WlApiEnvelope<WlSubjectResult>>(`/api/search/regon/${regon}?date=${date}`);
    const { subject, requestId, requestDateTime } = data.result;
    if (!subject) {
        return errorResult(`REGON ${regon} nie znaleziony w wykazie na dzien ${date}.`, "not_found");
    }
    return subjectResult(subject, requestId, requestDateTime, date, maxResult.max);
}

async function handleSearchBankAccount(args: Record<string, unknown>) {
    if (typeof args.bank_account !== "string") {
        return errorResult("parametr 'bank_account' jest wymagany (26 cyfr).", "missing_arg");
    }
    const account = normalizeAccount(args.bank_account);
    const accountError = validateAccount(args.bank_account, account);
    if (accountError) return accountError;
    const dateResult = dateOrToday(args);
    if ("error" in dateResult) return dateResult.error;
    const { date } = dateResult;
    const maxResult = maxAccountsArg(args);
    if ("error" in maxResult) return maxResult.error;

    const budget = consumeSearchBudget();
    if (!budget.ok) return errorResult(budget.message, "rate_limit_daily");

    const data = await apiGet<WlApiEnvelope<WlSubjectListResult>>(
        `/api/search/bank-account/${account}?date=${date}`,
    );
    const { subjects, requestId, requestDateTime } = data.result;
    if (!subjects || subjects.length === 0) {
        return errorResult(
            `Rachunek ${account} nie jest przypisany do zadnego podmiotu w wykazie na dzien ${date}.`,
            "not_found",
        );
    }
    const text =
        `Rachunek ${account}: przypisany do ${subjects.length} podmiot(ow) w wykazie na dzien ${date}.\n\n` +
        subjects
            .map((s) =>
                formatSubject(s, requestId, requestDateTime, date, {
                    maxAccounts: maxResult.max,
                    highlightAccount: account,
                }),
            )
            .join("\n\n---\n\n");
    return {
        content: [{ type: "text" as const, text }],
        structuredContent: {
            citations: subjects.map((s) => buildSubjectCitation(s, date, requestId)),
            subjects: subjects.map((s) => subjectSummary(s, maxResult.max, account)),
        },
    };
}

async function handleCheckNipBankAccount(args: Record<string, unknown>) {
    if (typeof args.nip !== "string") {
        return errorResult("parametr 'nip' jest wymagany.", "missing_arg");
    }
    if (typeof args.bank_account !== "string") {
        return errorResult("parametr 'bank_account' jest wymagany.", "missing_arg");
    }
    const nip = normalizeNip(args.nip);
    if (!isValidNipChecksum(nip)) {
        return errorResult(`'${args.nip}' nie jest poprawnym NIP-em.`, "invalid_nip");
    }
    const account = normalizeAccount(args.bank_account);
    const accountError = validateAccount(args.bank_account, account);
    if (accountError) return accountError;
    const dateResult = dateOrToday(args);
    if ("error" in dateResult) return dateResult.error;
    const { date } = dateResult;

    const budget = consumeCheckBudget();
    if (!budget.ok) return errorResult(budget.message, "rate_limit_daily");

    const data = await apiGet<WlApiEnvelope<WlAccountCheckResult>>(
        `/api/check/nip/${nip}/bank-account/${account}?date=${date}`,
    );
    const { accountAssigned, requestId, requestDateTime } = data.result;
    const isAssigned = accountAssigned === "TAK";
    const text = `${isAssigned ? "✅ PRZYPISANY" : "❌ NIEPRZYPISANY"}

NIP           : ${nip}
Rachunek      : ${account}
Wynik         : ${accountAssigned} (${isAssigned ? "rachunek jest przypisany do tego NIP" : "rachunek NIE jest przypisany do tego NIP"})
Data weryfikacji: ${date}

Request ID: ${requestId} | ${requestDateTime}
Wyszukiwarka: https://www.podatki.gov.pl/wykaz-podatnikow-vat-wyszukiwarka/`;

    return {
        content: [{ type: "text" as const, text }],
        structuredContent: {
            nip,
            bank_account: account,
            account_assigned: isAssigned,
            checked_date: date,
            request_id: requestId,
        },
    };
}

// ---------------------------------------------------------------------------
// Server wiring
// ---------------------------------------------------------------------------

const server = new Server(
    { name: "mcp-wl-vat", version: "1.1.1" },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: t.annotations,
    })),
}));

// Claude Code (i niektore inne klienty MCP) pokazuja modelowi TYLKO structuredContent, gdy jest
// obecne - pelny tekst odpowiedzi (content[].text) wtedy ginie (zgloszone 2026-12-02: sklad zarzadu,
// tresc przepisu). Dlatego kazdy wynik z structuredContent dostaje w nim tez pole "text" z pelna trescia.
export function zPelnymTekstem<T>(wynik: T): T {
    const r = wynik as unknown as { content?: Array<{ type?: string; text?: string }>; structuredContent?: unknown };
    const sc = r?.structuredContent;
    if (!sc || typeof sc !== "object" || Array.isArray(sc) || !Array.isArray(r.content)) return wynik;
    const tekst = r.content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n\n");
    if (!tekst) return wynik;
    const klucz = "text" in (sc as Record<string, unknown>) ? "tresc_pelna" : "text";
    r.structuredContent = { [klucz]: tekst, ...(sc as Record<string, unknown>) };
    return wynik;
}
{
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const zarejestruj = server.setRequestHandler.bind(server) as (...a: any[]) => unknown;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (server as any).setRequestHandler = (schema: unknown, handler: (...a: any[]) => unknown) =>
        zarejestruj(
            schema,
            schema === CallToolRequestSchema
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                ? async (...a: any[]) => zPelnymTekstem(await handler(...a))
                : handler,
        );
}

server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const a = (args ?? {}) as Record<string, unknown>;

    try {
        switch (name) {
            case "search_nip":
                return await handleSearchNip(a);
            case "search_regon":
                return await handleSearchRegon(a);
            case "search_bank_account":
                return await handleSearchBankAccount(a);
            case "check_nip_bank_account":
                return await handleCheckNipBankAccount(a);
            default:
                return errorResult(`Nieznane narzedzie: ${name}`, "missing_arg");
        }
    } catch (err: unknown) {
        if (err instanceof UpstreamError) {
            if (err.isRateLimit) {
                return errorResult(
                    `Ministerstwo Finansow zglosilo wyczerpanie dziennego limitu zapytan: ${err.message}. ` +
                        `Blokada trwa do polnocy i moze obejmowac caly adres IP biura.`,
                    "rate_limit_daily",
                );
            }
            if (err.isInvalidAccount) {
                return errorResult(
                    `MF odrzucilo numer rachunku jako niepoprawny (WL-111 - bledna suma kontrolna NRB), ` +
                        `mimo poprawnej dlugosci 26 cyfr: ${err.message}. To nie jest blad tego serwera - ` +
                        `sprawdz, czy numer rachunku zostal skopiowany poprawnie z faktury/dokumentu.`,
                    "invalid_bank_account",
                );
            }
            return errorResult(
                `Blad odpowiedzi wl-api.mf.gov.pl: ${err.message}. Jesli to blad walidacji MF (WL-1xx), ` +
                    "popraw parametr; w innym razie sprobuj ponownie raz za chwile.",
                "upstream_error",
            );
        }
        const msg = err instanceof Error ? err.message : String(err);
        return errorResult(`Blad komunikacji z wl-api.mf.gov.pl: ${msg}. Sprobuj ponownie za chwile.`, "upstream_error");
    }
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write("mcp-wl-vat server started (stdio transport)\n");
}

// Pomijamy uzycie eksportu jesli test importuje modul bez odpalania main().
void isValidNipFormat;
void isValidRegonChecksum;

main().catch((err) => {
    process.stderr.write(`Fatal error: ${err}\n`);
    process.exit(1);
});
