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
    isValidNipFormat,
    isValidNipChecksum,
    isValidRegonFormat,
    isValidRegonChecksum,
    isValidBankAccountFormat,
    isValidDateFormat,
    todayISO,
} from "./validate.js";
import {
    buildSubjectCitation,
    formatSubject,
    looksLikeDailyLimitError,
    looksLikeInvalidAccountMessage,
    type WlSubject,
} from "./format.js";

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

const BASE_URL = "https://wl-api.mf.gov.pl";
const HTTP_TIMEOUT_MS = 30000;
const DEFAULT_USER_AGENT = "mcp-wl-vat/1.0 (Legal Link, +https://github.com/PiotrWasniowski/mcp-wl-vat)";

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
            throw new UpstreamError(
                `HTTP ${res.status} ${res.statusText}: ${bodyText.slice(0, 300)}`,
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
        return JSON.parse(bodyText) as T;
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
            "adres, daty rejestracji/wykreslenia i zarejestrowane rachunki bankowe. " +
            "Liczy sie do dziennego limitu metody `search` (100/dzien z jednego IP). " +
            "Bledy: `invalid_nip`, `invalid_date`, `not_found`, `rate_limit_daily`, `upstream_error`.",
        inputSchema: {
            type: "object",
            properties: {
                nip: {
                    type: "string",
                    description: "NIP (10 cyfr, myslniki opcjonalne).",
                },
                date: {
                    type: "string",
                    description: "Data weryfikacji YYYY-MM-DD. Domyslnie dzisiaj.",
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
            "Bledy: `invalid_regon`, `invalid_date`, `not_found`, `rate_limit_daily`, `upstream_error`.",
        inputSchema: {
            type: "object",
            properties: {
                regon: {
                    type: "string",
                    description: "REGON (9 lub 14 cyfr).",
                },
                date: {
                    type: "string",
                    description: "Data weryfikacji YYYY-MM-DD. Domyslnie dzisiaj.",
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
            "(26 cyfr, format NRB, bez 'PL' na poczatku). Przydatne, gdy masz numer " +
            "konta z faktury i chcesz sprawdzic, czy zgadza sie z bialla lista PRZED " +
            "przelewem (transakcje >15 000 zl na konto poza wykazem = brak KUP + " +
            "odpowiedzialnosc solidarna VAT). Liczy sie do limitu metody `search`. " +
            "Bledy: `invalid_bank_account`, `invalid_date`, `not_found`, `rate_limit_daily`, `upstream_error`.",
        inputSchema: {
            type: "object",
            properties: {
                bank_account: {
                    type: "string",
                    description: "Numer rachunku bankowego, 26 cyfr, bez spacji/myslnikow/prefiksu PL.",
                },
                date: {
                    type: "string",
                    description: "Data weryfikacji YYYY-MM-DD. Domyslnie dzisiaj.",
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
                    description: "Data weryfikacji YYYY-MM-DD. Domyslnie dzisiaj.",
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
- Rachunek bankowy: 26 cyfr (NRB), bez prefiksu PL.
- Data: YYYY-MM-DD, domyslnie dzisiaj.

## Iteracja po bledach

Tool zwraca \`isError: true\` + tekst z prefixem \`[code]\`. Kody:
- \`missing_arg\` - brakujacy wymagany parametr.
- \`invalid_nip\` / \`invalid_regon\` / \`invalid_date\` - zly format lub suma kontrolna wykryta LOKALNIE. Nie wysylano zapytania do MF, limit dzienny nie zostal zuzyty.
- \`invalid_bank_account\` - dwa mozliwe momenty: (a) lokalnie, zla dlugosc (nie 26 cyfr) - limit nie zuzyty; (b) po stronie MF, kod WL-111 - numer ma poprawna dlugosc, ale zla suma kontrolna NRB (potwierdzone empirycznie - ten serwer NIE liczy sam sumy NRB, polega na MF). W tym drugim przypadku zapytanie JUZ zuzylo slot z limitu.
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
    if (args.date === undefined) return { date: todayISO() };
    if (typeof args.date !== "string" || !isValidDateFormat(args.date)) {
        return { error: errorResult("parametr 'date' musi byc w formacie YYYY-MM-DD.", "invalid_date") };
    }
    return { date: args.date };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function handleSearchNip(args: Record<string, unknown>) {
    if (typeof args.nip !== "string") {
        return errorResult("parametr 'nip' jest wymagany (10 cyfr).", "missing_arg");
    }
    const nip = normalizeDigits(args.nip);
    if (!isValidNipChecksum(nip)) {
        return errorResult(
            `'${args.nip}' nie jest poprawnym NIP-em (zly format albo zla suma kontrolna).`,
            "invalid_nip",
        );
    }
    const dateResult = dateOrToday(args);
    if ("error" in dateResult) return dateResult.error;
    const { date } = dateResult;

    const budget = consumeSearchBudget();
    if (!budget.ok) return errorResult(budget.message, "rate_limit_daily");

    const data = await apiGet<WlApiEnvelope<WlSubjectResult>>(`/api/search/nip/${nip}?date=${date}`);
    const { subject, requestId, requestDateTime } = data.result;
    if (!subject) {
        return errorResult(`NIP ${nip} nie znaleziony w wykazie na dzien ${date}.`, "not_found");
    }
    return {
        content: [{ type: "text" as const, text: formatSubject(subject, requestId, requestDateTime, date) }],
        structuredContent: { citations: [buildSubjectCitation(subject, date, requestId)] },
    };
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

    const budget = consumeSearchBudget();
    if (!budget.ok) return errorResult(budget.message, "rate_limit_daily");

    const data = await apiGet<WlApiEnvelope<WlSubjectResult>>(`/api/search/regon/${regon}?date=${date}`);
    const { subject, requestId, requestDateTime } = data.result;
    if (!subject) {
        return errorResult(`REGON ${regon} nie znaleziony w wykazie na dzien ${date}.`, "not_found");
    }
    return {
        content: [{ type: "text" as const, text: formatSubject(subject, requestId, requestDateTime, date) }],
        structuredContent: { citations: [buildSubjectCitation(subject, date, requestId)] },
    };
}

async function handleSearchBankAccount(args: Record<string, unknown>) {
    if (typeof args.bank_account !== "string") {
        return errorResult("parametr 'bank_account' jest wymagany (26 cyfr).", "missing_arg");
    }
    const account = normalizeDigits(args.bank_account);
    if (!isValidBankAccountFormat(account)) {
        return errorResult(`'${args.bank_account}' nie jest poprawnym numerem rachunku (wymagane 26 cyfr).`, "invalid_bank_account");
    }
    const dateResult = dateOrToday(args);
    if ("error" in dateResult) return dateResult.error;
    const { date } = dateResult;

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
    const text = subjects
        .map((s) => formatSubject(s, requestId, requestDateTime, date))
        .join("\n\n---\n\n");
    return {
        content: [{ type: "text" as const, text }],
        structuredContent: {
            citations: subjects.map((s) => buildSubjectCitation(s, date, requestId)),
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
    const nip = normalizeDigits(args.nip);
    if (!isValidNipChecksum(nip)) {
        return errorResult(`'${args.nip}' nie jest poprawnym NIP-em.`, "invalid_nip");
    }
    const account = normalizeDigits(args.bank_account);
    if (!isValidBankAccountFormat(account)) {
        return errorResult(`'${args.bank_account}' nie jest poprawnym numerem rachunku (wymagane 26 cyfr).`, "invalid_bank_account");
    }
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
    { name: "mcp-wl-vat", version: "1.0.0" },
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
                `Blad komunikacji z wl-api.mf.gov.pl: ${err.message}. Sprobuj ponownie za chwile.`,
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
