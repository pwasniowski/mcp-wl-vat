# mcp-wl-vat

## Instalacja (zalecana, Windows / macOS / Linux)

Jednorazowo w terminalu (wymaga Node.js 20+):

```bash
npm install -g https://github.com/pwasniowski/mcp-wl-vat/archive/refs/heads/main.tar.gz
```

Potem w `claude_desktop_config.json` (sciezke do folderu sprawdzisz komenda `npm root -g`):

```json
"wl-vat": { "command": "node", "args": ["<npm root -g>/@legal-link/mcp-wl-vat/dist/index.js"] }
```

Windows, domyslnie: `C:\\Users\\<uzytkownik>\\AppData\\Roaming\\npm\\node_modules\\@legal-link\\mcp-wl-vat\\dist\\index.js`.
Aktualizacja: ta sama komenda `npm install -g ...`, potem restart Claude.

Gotowy `dist/` jest w repozytorium, wiec instalacja niczego nie kompiluje (kilka sekund).
Uruchamianie przez `npx -y github:...` (opisane nizej) tez dziala, ale przy pierwszym starcie
bywa wolniejsze niz limit startu Claude Desktop.


MCP server dla polskiej **białej listy podatników VAT** (Wykaz Podatników VAT) przez
oficjalne, bezpłatne API Ministerstwa Finansów (`wl-api.mf.gov.pl`). Zero kluczy API.

Autor: Piotr Waśniowski, Legal Link. Repozytorium: [github.com/pwasniowski/mcp-wl-vat](https://github.com/pwasniowski/mcp-wl-vat)
(paczka npm: `@legal-link/mcp-wl-vat`).

## Instalacja

Wymaga Node 18+.

### Uruchomienie prosto z GitHuba (bez wydania na npm)

```bash
npx -y github:pwasniowski/mcp-wl-vat
```

`npx` klonuje repo, instaluje zależności i buduje `dist/` skryptem `prepare`, po czym startuje
serwer stdio. Konkretną wersję przypniesz przez `github:pwasniowski/mcp-wl-vat#<tag-lub-commit>`.

### Claude Desktop

Dopisz do `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`,
Windows: `%APPDATA%\Claude\`) i zrestartuj Claude Desktop:

```json
{
  "mcpServers": {
    "wl-vat": {
      "command": "npx",
      "args": ["-y", "github:pwasniowski/mcp-wl-vat"]
    }
  }
}
```

Po publikacji na npm to samo działa z `"args": ["-y", "@legal-link/mcp-wl-vat"]`.

Zbudowany dla Legal Link, w konwencji tego samego fleetu co `mcp-saos` / `mcp-krs` /
`mcp-nsa` / `mcp-isap` / `mcp-eu-sparql` (MateMatic) — ten sam kontrakt
`structuredContent.citations`, ten sam wzorzec kodów błędów, ten sam `drift` test.

## Dlaczego własny, a nie istniejący `nip-checker-mcp`

Sprawdziliśmy istniejący projekt (`solverio-pl/nip-checker-mcp`) przed napisaniem tego.
Braki, które zdecydowały o budowie od zera:

- brak rozróżnienia kodów błędów — awaria sieci, błędny NIP i **wyczerpany dzienny limit
  zapytań MF** wszystkie zwracały identyczny, generyczny komunikat,
- brak jakiejkolwiek ochrony przed przekroczeniem dziennego limitu MF (100 zapytań/dzień
  metodą `search`, do 5000 metodą `check`) — po przekroczeniu MF blokuje **cały adres IP**
  do północy, co przy jednym IP biurowym oznacza blokadę dla całej kancelarii,
- brak wyszukiwania po REGON i po numerze konta,
- zero testów.

## Tools

- **`search_nip(nip, date?, max_accounts?)`** — status VAT + dane podmiotu po NIP.
- **`search_regon(regon, date?, max_accounts?)`** — jak wyżej, po REGON.
- **`search_bank_account(bank_account, date?, max_accounts?)`** — jaki podmiot ma przypisany dany rachunek
  (pytany rachunek wypisany jako pierwszy).
- **`check_nip_bank_account(nip, bank_account, date?)`** — TAK/NIE: czy dany rachunek jest
  przypisany do danego NIP. Wyższy dzienny limit (5000) niż metoda `search` (100) —
  preferowany, gdy znasz oba identyfikatory.

Każda odpowiedź zawiera `structuredContent.citations`:
`{ title, url, nip, regon, krs, status_vat, checked_date, request_id, accounts_total }`.

**Rachunki bankowe.** Duże spółki mają w wykazie po 250+ rachunków. Narzędzia `search_*` podają
zawsze łączną liczbę rachunków i wypisują najwyżej `max_accounts` pozycji (domyślnie 10,
0 = tylko liczba, maks. 500). Konkretny rachunek sprawdzaj przez `check_nip_bank_account`.

**Osoby.** Wypisywane są wszystkie trzy listy z API MF: `representatives` (reprezentanci),
`authorizedClerks` (prokurenci), `partners` (wspólnicy) — `firstName`/`lastName` albo
`companyName`, plus NIP/PESEL, jeśli MF je poda. Pusta lista jest opisana wprost jako „pusta lista
w wykazie MF” (MF często nie publikuje tych danych dla dużych spółek — to nie znaczy, że
podmiot nie ma reprezentantów; skład organów sprawdzisz w KRS).

**Data.** `date` domyślnie = dzisiaj wg czasu polskiego (Europe/Warsaw); data musi istnieć
w kalendarzu i nie może być z przyszłości (sprawdzane lokalnie).

## Ochrona przed limitem dziennym

Ten serwer prowadzi **lokalny licznik w pamięci procesu** (nietrwały — restart = reset) i
sam odmawia wykonania zapytania (`rate_limit_daily`) z marginesem przed oficjalnym limitem
MF (90/100 dla `search`, 4800/5000 dla `check`). To siatka bezpieczeństwa, nie księgowość —
nie chroni przed przekroczeniem realnego limitu MF, jeśli kilka osób w biurze pyta
niezależnie z tego samego adresu IP.

Walidacja NIP/REGON/rachunku (z sumami kontrolnymi, w tym NRB mod 97) i daty odbywa się
**przed** wysłaniem zapytania — literówka nie zużywa slotu z dziennego budżetu. Prefiks `PL`
i spacje w NIP/rachunku są usuwane.

## Potwierdzone empirycznie (2026-08-05, live test na produkcyjnym API)

- **WL-111** ("Nieprawidłowy numer konta bankowego") — realny kod błędu MF, zwracany gdy
  numer rachunku ma poprawną długość (26 cyfr) ale błędną sumę kontrolną NRB. Od 1.1.0
  serwer liczy sumę NRB **lokalnie** (taki numer nie zużywa już slotu z limitu); mapowanie
  WL-111 na `invalid_bank_account` zostaje jako siatka bezpieczeństwa.
- `search_nip` na prawdziwym NIP (ORLEN, 7740001454) zwraca poprawne dane, zgodne co do
  NIP/REGON/KRS z tym, co zwraca `mcp-krs`.

## Wciąż niezweryfikowane

Dokładny format błędu MF przy przekroczeniu **dziennego limitu zapytań** (spodziewany kod
`WL-191` wg wpisów na forach branżowych, nie potwierdzony na żywo — nikt jeszcze nie
uderzył w ten limit w testach). Detekcja (`looksLikeDailyLimitError` w `src/format.ts`)
działa na dopasowaniu frazy, nie sztywnego kodu. Jeśli kiedyś faktycznie zobaczysz ten
błąd w praktyce, sprawdź, czy wykrywanie zadziałało poprawnie — jeśli nie, popraw regex.

## Build + run
```
npm install
npm run build
npm start # stdio transport

npm run drift # offline - spójność INSTRUCTIONS/TOOLS/ErrorCode
npm run test:offline # offline - walidacja sum kontrolnych, formatowanie
npm run test:e2e     # offline - serwer przez MCP na lokalnej atrapie API MF (WL_BASE_URL)
npm run smoke # LIVE - wl-api.mf.gov.pl, zużywa realny dzienny limit
```
## Konfiguracja Claude Desktop z lokalnego klona

```json
{
  "mcpServers": {
    "wl-vat": {
      "command": "node",
      "args": ["<ścieżka>/mcp-wl-vat/dist/index.js"]
    }
  }
}
```

## Limity API (oficjalne, gov.pl, stan 01.01.2025)

- Metoda `search`: 100 zapytań/dzień z jednego IP, po max 30 podmiotów na zapytanie.
- Metoda `check`: do 5000 podmiotów/dzień.
- Po przekroczeniu: blokada IP do północy — obejmuje też ludzką wyszukiwarkę na
  podatki.gov.pl.

Dokumentacja MF: <https://www.gov.pl/web/kas/api-wykazu-podatnikow-vat>

## License

MIT.
