# Scopes

Ein Scope ist eine einzelne Berechtigung, die der Mandant seiner Kanzlei erteilt. Vergeben werden sie beim Verbindungsaufbau und sind danach jederzeit einzeln änderbar oder widerrufbar. Lesen ist der Default, Schreiben muss der Mandant bewusst freigeben.

Quelle: Planungskonzept OpenGewerk Kanzlei v1.3, Abschnitt 2.5.

| Scope | Inhalt | Default |
| --- | --- | --- |
| `read:ledger` | Journal, Konten, Salden, OP-Listen | ja |
| `read:documents` | Belegbilder, E-Rechnungs-XML | ja |
| `read:periods` | Festschreibungsstatus, USt-VA-Werte | ja |
| `write:comments` | Rückfragen und Kommentare an Belegen | ja |
| `write:proposals` | Buchungs-/Kontierungsvorschläge (Mandant bestätigt) | optional |
| `write:coa` | Kontenrahmen-Profil, Automatikkonten pushen | optional |
| `write:closing` | Abschlussbuchungen direkt buchen | optional, nur Berufsträger |
| `export:audit` | Z1-Z3/GDPdU-Export auslösen | optional |

## Zuordnung zu den Endpunkten

Diese Zuordnung steht seit Version 0.2.0 auch in der OpenAPI-Datei selbst: Das Sicherheitsschema `taxFirmToken` ist ein OAuth-2.0-Schema mit dem Flow `clientCredentials`, und jede Operation deklariert den Scope, den sie verlangt. Ein Konformitätstest kann die Zuordnung damit prüfen, statt sie aus dieser Tabelle ablesen zu müssen. Die Tabelle bleibt als lesbare Fassung daneben stehen, sie ist nicht die Quelle.

| Endpunkt | Nötiger Scope |
| --- | --- |
| `GET /journal`, `GET /accounts`, `GET /balances`, `GET /open-items` | `read:ledger` |
| `GET /documents/{id}` | `read:documents` |
| `GET /periods` | `read:periods` |
| `GET /inquiries`, `POST /inquiries` | `write:comments` |
| `GET /proposals` | `write:proposals` |
| `POST /proposals` | `write:proposals`, für direktes Buchen zusätzlich `write:closing` |
| `PUT /coa-profile` | `write:coa` |
| `POST /audit-export` | `export:audit` |
| `GET /access-log` | kein zusätzlicher Scope |
| `POST /token` | kein Token, stattdessen Einladungscode oder Erneuerungstoken |

Zwei Stellen sind in der OpenAPI-Datei bewusst nicht ausdrückbar und stehen nur hier:

- Bei `POST /proposals` verlangt die Datei `write:proposals`. Dass direktes Buchen zusätzlich `write:closing` braucht, hängt vom Inhalt der Anfrage ab und lässt sich in OpenAPI nicht an die Operation binden. Der Server prüft es, der Konformitätstest deckt es als eigenen Fall ab.
- `GET /access-log` verlangt keinen zusätzlichen Scope, in der Datei steht dort eine leere Scope-Liste. Ein gültiger Token genügt.

Einen Scope für Stammdaten gibt es seit 0.8.0 nicht mehr. Es gab keinen Endpunkt dazu, und ein Mandant hätte etwas freigegeben, das niemand abrufen kann. Name und Nummer eines Geschäftspartners stehen am offenen Posten, am Beleg steht sein Name. Seine Anschrift zeigt das Belegbild, wenn es eines gibt. Braucht der Hub mehr, kommt der Endpunkt mit seinem Scope in einer Nebenversion; für bestehende Verbindungen ändert sich dadurch nichts.

## Regeln für Implementierer

- Fehlt ein Scope, ist die Antwort HTTP 403 mit dem Namen des fehlenden Scopes im Fehlerobjekt. Nicht HTTP 404, denn die Kanzlei soll den Unterschied zwischen "darf ich nicht" und "gibt es nicht" erkennen.
- Ein Widerruf wirkt sofort, nicht erst beim nächsten Token-Wechsel.
- Der Token wird unter `POST /token` ausgegeben und erneuert, siehe dort: Tausch des Einladungscodes, Laufzeiten, und wann ein altes Paar verfällt.
- `write:closing` ist im Mandantensystem an den Berufsträger gebunden, nicht an die Kanzlei als Ganzes.
- Jeder Zugriff wird protokolliert, unabhängig davon, ob er erfolgreich war.
