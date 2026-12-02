# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) +
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.1] - 2026-12-02

### Naprawione
- Pelny tekst odpowiedzi jest teraz takze w `structuredContent.text`. Claude Code pokazuje modelowi tylko `structuredContent`, gdy jest obecne - tekst z `content` (np. sklad zarzadu, tresc przepisu, uzasadnienie) do niego nie docieral (zgloszone 2026-12-02).

## [1.1.0] - 2026-12-01

Poprawki po zgloszeniu uzytkownika testujacego zywy konektor. Repozytorium:
github.com/pwasniowski/mcp-wl-vat. Weryfikacja: testy offline (jednostkowe + E2E przez protokol
MCP na lokalnej atrapie API MF z fiksturami w ksztalcie odpowiedzi wl-api.mf.gov.pl). Zywe API MF
bylo niedostepne ze srodowiska, w ktorym przygotowano te zmiane - NIE zweryfikowane na zywo.

### Added

- Parametr `max_accounts` (0-500, domyslnie 10) w `search_nip`, `search_regon`,
  `search_bank_account`: zawsze laczna liczba rachunkow + najwyzej N pozycji i podpowiedz
  (`check_nip_bank_account`). Duze spolki (250+ rachunkow) nie zjadaja juz kontekstu.
  `search_bank_account` wypisuje pytany rachunek jako pierwszy.
- `structuredContent.subject` / `subjects[]`: `accounts_total`, `accounts_listed`, liczebnosc list
  osob; `citations[].accounts_total`.
- Prokurenci (`authorizedClerks`) i wspolnicy (`partners`) obok reprezentantow; podstawy
  odmowy/wykreslenia/przywrocenia; adres dzialalnosci obok adresu siedziby.
- Lokalna suma kontrolna NRB (mod 97) - literowka w rachunku nie zuzywa limitu MF.
- Kod bledu `invalid_arg` (np. `max_accounts` spoza zakresu).
- `WL_BASE_URL` (env) i `npm run test:e2e` (`test/e2e-offline.mjs`, fikstury `test/fixtures/`).

### Fixed

- **Reprezentanci puste**: czytane bylo tylko imie/nazwisko - podmiot-osoba prawna
  (`companyName`) dawal pusty wpis; pusta lista i brak pola wychodzily jako to samo "brak danych".
  Teraz: pusta lista = "pusta lista w wykazie MF" z wyjasnieniem, brak pola = "brak danych".
- Data domyslna i dzienny budzet liczone w strefie Europe/Warsaw (bylo UTC - po polnocy czasu
  polskiego serwer pytal o wczorajszy dzien).
- Walidacja daty odrzuca daty nieistniejace (2026-02-31 przechodzilo przez `Date.parse`) i
  przyszle - bez zuzycia limitu.
- NIP i rachunek z prefiksem `PL` / spacjami sa normalizowane.
- Bledy MF `{code, message}` (WL-1xx) czytelne w komunikacie; odpowiedz nie-JSON lub bez
  `result` -> `upstream_error` z opisem zamiast bledu parsera. Mapowanie WL-111 i limitu bez zmian.

### Changed

- `package.json`: `repository`/`homepage`/`bugs` -> github.com/pwasniowski/mcp-wl-vat.
- README: instalacja `npx -y github:pwasniowski/mcp-wl-vat` + konfiguracja Claude Desktop.

## [1.0.0]

Pierwsze wydanie: `search_nip`, `search_regon`, `search_bank_account`, `check_nip_bank_account`,
lokalny budzet dzienny, walidacja NIP/REGON, mapowanie WL-111.
