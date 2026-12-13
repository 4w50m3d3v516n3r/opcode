# Opcode-Benutzerhandbuch

> **English:** [User guide](USER_GUIDE.md)

Opcode ist eine Windows-IDE für C, C++ und x86/x86-64-Assembler (NASM und
GAS) auf Basis der GNU-Toolchain (GCC/MinGW-w64, GDB, binutils, NASM, CMake).
Dieses Handbuch zeigt die tägliche Arbeit anhand von Screenshots der echten
Anwendung; wie man Plugins schreibt, steht in
[`PLUGIN_GUIDE.md`](PLUGIN_GUIDE.md) (Englisch).

Die Oberfläche von Opcode ist englisch. Befehle, Schaltflächen und Felder
stehen hier deshalb so, wie sie auf dem Bildschirm erscheinen (**fett**), die
Erklärungen auf Deutsch.

Die Screenshots begleiten ein Beispielprojekt von Anfang bis Ende: die
Vorlage **Mixed C++ + Assembly**, ein C++-Programm, das in NASM und GAS
geschriebene Funktionen aufruft. Sie entstehen mit
`node tests/e2e/screenshots.mjs`, das die Anwendung genauso steuert wie die
End-to-End-Tests, und lassen sich nach jeder Änderung an der Oberfläche neu
aufnehmen.

**Inhalt**

1. [Das Fenster im Überblick](#1-das-fenster-im-überblick)
2. [Installation und erster Start](#2-installation-und-erster-start)
3. [Menüs und Symbolleisten](#3-menüs-und-symbolleisten)
4. [Projekte](#4-projekte)
5. [Bearbeiten](#5-bearbeiten)
6. [Erstellen und Ausführen](#6-erstellen-und-ausführen)
7. [Die Ausgabe untersuchen](#7-die-ausgabe-untersuchen)
8. [Debuggen](#8-debuggen)
9. [Pakete](#9-pakete)
10. [Claude](#10-claude)
11. [Plugins](#11-plugins)
12. [Darstellung und Barrierefreiheit](#12-darstellung-und-barrierefreiheit)
13. [Tastenkürzel](#13-tastenkürzel)
14. [Einstellungen](#14-einstellungen)
15. [Updates](#15-updates)
16. [Wo was liegt](#16-wo-was-liegt)
17. [Fehlerbehebung](#17-fehlerbehebung)
18. [Was Opcode über das Netzwerk sendet](#18-was-opcode-über-das-netzwerk-sendet)

---

## 1. Das Fenster im Überblick

![Das Opcode-Fenster mit geöffnetem Projekt](images/build-log.png)

| Bereich           | Inhalt                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Titelleiste**   | Die **Menüleiste** (File, Edit, View, Project, Build, Debug, Tools, Window, Help), der Name des geöffneten Ordners (und _Debugging_, solange eine Sitzung läuft), dann die Fensterschaltflächen. Siehe [Menüs und Symbolleisten](#3-menüs-und-symbolleisten).                                                                                                                                     |
| **Symbolleisten** | Unter der Menüleiste: **Standard** (neues Projekt, öffnen, speichern, rückgängig/wiederholen, **Konfiguration**, **Plattform**, Run-Profil, Programmargumente, **Start**), **Build** (erstellen, neu erstellen, bereinigen, abbrechen) und **Debug** (anhalten, beenden, neu starten, Schrittbetrieb, Debug-Fenster). **View > Toolbars** blendet jede ein oder aus.                              |
| **Linker Dock**   | Explorer, Search, Packages, Plugins als Reiter.                                                                                                                                                                                                                                                                                                                                                   |
| **Dokumente**     | Quelldateien und Ansichten (Assembler-Ausgabe, Objektinfo, Einstellungen, …) als Reiter.                                                                                                                                                                                                                                                                                                          |
| **Unterer Dock**  | Output, Build-Log, Problems, Terminal, Debug Console; beim Debuggen außerdem Variables, Watch und Memory, jeweils in einer eigenen Gruppe, damit mehrere nebeneinander sichtbar sind.                                                                                                                                                                                                             |
| **Rechter Dock**  | Erscheint, wenn dort etwas liegt: Claude, Plugin-Fenster; beim Debuggen Call Stack, Breakpoints, Modules über Registers und Raw Stack.                                                                                                                                                                                                                                                            |
| **Statusleiste**  | Von links: Toolchain-Status (hier _UCRT64 · GCC 16.1.0_; Klick öffnet Toolchain Setup), das **Run-Profil** (_Demo_, also was Strg+F5 startet), das Ergebnis des letzten Builds (Klick öffnet das Log), Fehler und Warnungen, die Sprachserver (asm-lsp, clangd; grün heißt: läuft). Rechts: Cursorposition, Kodierung, Zeilenenden, Sprachmodus, aktive/alle Plugins mit Code und das Farbschema. |

Jeder Dock enthält eine oder mehrere **Reitergruppen**: unten nebeneinander,
links und rechts übereinander. Ziehen Sie den Reiter eines Fensters auf die
Reiter einer anderen Gruppe, um es dort einzureihen, oder auf die
Andockhilfe, die beim Ziehen erscheint (links, rechts, unten, Dokumente),
um ihm eine eigene Gruppe zu geben. Die Linie zwischen zwei Gruppen und der
Rand eines Docks lassen sich ziehen. Das **×** eines Reiters (oder Entf,
oder ein Mittelklick) schließt ein Dokument bzw. blendet ein Toolfenster
aus; das Menü **View** holt Toolfenster zurück. **Window > Reset Window
Layout** stellt die Standardanordnung wieder her.

## 2. Installation und erster Start

Starten Sie `Opcode_<version>_x64-setup.exe`. Das Setup installiert nur für
Ihren Benutzer (keine Administratorrechte nötig) und legt einen Eintrag im
Startmenü an. Solange Opcode ohne Code-Signing-Zertifikat ausgeliefert wird,
kann Windows vor einem unbekannten Herausgeber warnen.

### Toolchain Setup

Beim ersten Start öffnet sich **Toolchain Setup**. Opcode übersetzt nichts
selbst, sondern verwendet die GNU-Werkzeuge. Setup findet sie, installiert
Fehlendes und prüft, dass sie wirklich funktionieren.

![Toolchain Setup: gefundene Umgebungen und Werkzeuge](images/setup-detect.png)

**Schritt 1, Environment.** Opcode sucht nach MSYS2 (UCRT64 für x64, MINGW32
für x86) und eigenständigen MinGW-w64-Ordnern und listet jede gefundene
Umgebung mit der Zahl der enthaltenen Werkzeuge (von zehn). _Complete_
bedeutet: alles vorhanden; _4 missing_: einige Werkzeuge müssen installiert
oder angegeben werden. Wählen Sie die gewünschte Umgebung (hier MSYS2 UCRT64
in `C:\msys64`).

- **Detect again** sucht erneut, etwa nachdem Sie etwas von Hand installiert
  haben.
- **I have it, point to it…** wählt ein Werkzeug oder einen Ordner, den Opcode
  nicht selbst gefunden hat.
- **Also 32-bit** nimmt die MINGW32-Umgebung für x86-Programme hinzu (wird
  bei Bedarf installiert).
- **New GAS files use** legt die Syntax für neue GAS-Dateien fest: Intel oder
  AT&T.

**Schritt 2, Tools.** Zu jedem Werkzeug (CMake, Ninja, GCC, G++, GDB, GNU
as/ld, NASM, clangd, asm-lsp, GNU make) sehen Sie Version und Pfad. Fehlende
Werkzeuge können aus den offiziellen Quellen installiert (MSYS2-Paketquellen
oder winget), von Hand angegeben oder, falls optional, übersprungen werden.

**Schritt 3, Validate.** **Validate** erstellt, startet und debuggt kleine
Programme in einem temporären Ordner: ein CMake-+-Ninja-Projekt, C, C++, NASM
(win64), GAS in Intel- und AT&T-Syntax, einen GDB-Haltepunkt und den
Handshake des GDB Debug Adapter Protocol. Zu jeder Prüfung steht die Dauer.

![Toolchain Setup: alle Prüfungen bestanden](images/setup-validated.png)

Nur wenn alle Prüfungen bestehen (oder das Werkzeug übersprungen wurde), wird
die Toolchain als **Ready** gespeichert, und die Statusleiste wird grün.
Schlägt eine Prüfung fehl, zeigt Setup den genauen Befehl, seine Ausgabe und
einen Lösungsvorschlag: Werkzeug installieren, Pfad angeben oder erneut
suchen.

Setup lässt sich jederzeit mit **Set Up Toolchains…** oder per Klick auf den
Toolchain-Eintrag in der Statusleiste wieder öffnen. Für Rechner ohne
Internet laufen die Installer auch von Hand:
`powershell -ExecutionPolicy Bypass -File scripts\Install-Toolchains.ps1`.

### Die Startseite

![Die Startseite (Welcome)](images/welcome.png)

Die Startseite listet die üblichen ersten Schritte (Ordner oder Datei
öffnen, Projekt anlegen, Toolchains einrichten) und weitere Ziele (alle
Befehle, Farbschema, Einstellungen, Tastenkürzel, Plugins, Claude), jeweils
mit Tastenkürzel. **Welcome** (Kategorie Help) holt sie zurück.

## 3. Menüs und Symbolleisten

Alles, was Opcode kann, steht in einem **Menü**, aufgeteilt wie in Visual
Studio:

![Das Menü Build](images/menus.png)

| Menü        | Inhalt                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **File**    | New Project, New File/Folder, Open Folder, Open File, Go to File, Save, Save All, Rename, Delete, Close, Close All Documents, Exit                                 |
| **Edit**    | Undo, Redo, Cut, Copy, Paste, Find, Replace, Find in Files, Go to Line/Symbol/Definition; **Advanced**: Format Document, Kommentare, Sprachmodus                   |
| **View**    | Die Toolfenster (Explorer, Search, Packages, Plugins, Claude, Output, Build Log, Error List, Terminal, Debug Windows), **Toolbars**, die Docks, Zoom               |
| **Project** | Configure, **Run Profile**, Program Arguments, Pakete und Include-Pfade                                                                                            |
| **Build**   | Build, Rebuild, Clean, Build Current File Only, Cancel, **Configuration**, **Platform**, die Assembler-, Präprozessor- und Objektansichten, Build Log              |
| **Debug**   | **Windows**, Start/Continue, Start and Stop at main, Start Without Debugging, Attach, Break All, Stop, Restart, Schrittbetrieb, Toggle Breakpoint, Evaluate        |
| **Tools**   | Toolchain Setup, Terminals, **Claude**, **Plugins**, je Plugin-Kategorie ein Untermenü mit ihren Befehlen, Tastenkürzel, Farbschemata, **Options** (Einstellungen) |
| **Window**  | Move Window, Close Document(s), Reset Window Layout, die Liste der geöffneten Dokumente                                                                            |
| **Help**    | Welcome, Keyboard Shortcuts, Check for Updates, About                                                                                                              |

Jeder Eintrag zeigt rechts sein Tastenkürzel; Einträge, die gerade nichts
bewirken, sind abgeblendet. Die Tastatur funktioniert wie unter Windows:
**Alt+F** öffnet File (der unterstrichene Buchstabe jedes Menüs), **Alt**
allein wechselt in die Menüleiste, die Pfeiltasten bewegen sich durch Menüs
und Untermenüs, **Eingabe** führt einen Eintrag aus, **Esc** schließt das
Menü. Der Editor behält Cursor und Auswahl, solange ein Menü offen ist.

Die **Symbolleisten** unter der Menüleiste enthalten die häufigen Aktionen
als Schaltflächen und Auswahllisten: Konfiguration und Plattform, das
Run-Profil und die Programmargumente stehen wie in Visual Studio neben
**Start**. Der Tooltip einer Schaltfläche nennt Namen und Tastenkürzel.

Braucht ein Befehl eine Antwort (eine Datei, einen Prozess, ein Farbschema
wählen; einen Namen eingeben), öffnet sich oben im Fenster eine kleine Liste
mit Textfeld: tippen filtert, **Eingabe** wählt, **Esc** bricht ab. **Go to
File** (Strg+P) funktioniert genauso.

## 4. Projekte

### Neues Projekt

**New Project** (Strg+Umschalt+N) zeigt die Vorlagen in zwei Gruppen.

![New Project mit den Assembler-Vorlagen](images/new-project.png)

- **C/C++**: Konsolenprogramme in C und C++, Win32-GUI, DLL, statische
  Bibliothek mit Tests, Windows-Dienst, COM-Server, Direct3D 11, SDL2 + Dear
  ImGui, ASIO-Echo-Server.
- **Assembly**: NASM- und GAS-Konsolenprogramme (x64 und 32 Bit), NASM- und
  GAS-Win32-GUI-Programme, das in diesem Handbuch verwendete Beispiel **Mixed
  C++ + Assembly**, eine Spielwiese für GCC-Inline-Assembler und ein
  SIMD-Labor (C-Referenz gegen handgeschriebenes SSE/AVX).

Jede Karte zeigt die unterstützten Architekturen (`x64`, `x86`). Wählen Sie
eine Vorlage, geben Sie den Projektnamen und den Zielordner ein. Bei
C/C++-Projekten können Sie zusätzlich **Bibliotheken** ankreuzen (Boost,
ASIO, fmt, nlohmann/json, Catch2, …, passend zur Projektart vorgeschlagen);
sie werden nach **Create** installiert, und ihre CMake-Änderungen werden
einmal zur Prüfung angezeigt.

Jedes Projekt ist ein gewöhnliches CMake-Projekt mit `CMakePresets.json`,
Run-Profilen und README und lässt sich daher auch mit jedem anderen
CMake-Werkzeug bauen. Opcode speichert seine eigenen Projektangaben in
`opcode.project.json`.

### Vorhandenen Code öffnen

- **Open Folder** (Strg+K Strg+O): CMake-Ordner, Makefile-Ordner oder
  beliebige Ordner.
- **Open File** (Strg+O): Eine einzelne `.c`-, `.cpp`-, `.asm`- oder
  `.S`-Datei lässt sich ohne Projekt bauen.
- **Architektur** (x64/x86) und **Konfiguration** (Debug, Release,
  RelWithDebInfo, MinSizeRel) wählen Sie in der Standard-Symbolleiste (oder
  unter **Build > Configuration / Platform**). Sie gelten für
  Builds, Programmstarts, Debugging, die MSYS2-Shell und die Sprachserver.

## 5. Bearbeiten

### C und C++

Vervollständigung, Diagnosen, Gehe zu Definition, Verweise suchen und
Umbenennen liefert **clangd**. Opcode konfiguriert clangd aus dem Build
(`compile_commands.json`), sodass es dieselben Include-Pfade und Defines
sieht wie der Compiler. Vor dem ersten Build muss clangd raten, und manche
Includes werden womöglich als fehlend markiert.

**Format Document** (Shift+Alt+F) verwendet clang-format, das mit clangd
installiert wird. Eine eigene `.clang-format`-Datei des Projekts hat immer
Vorrang. Ohne sie bestimmt die Einstellung `format.braceStyle`, wo
öffnende geschweifte Klammern stehen:

| Wert                | Klammern                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------- |
| `attach` (Standard) | in derselben Zeile: `int main(void) {`                                                               |
| `linux`             | in eigener Zeile bei Funktionen, Klassen und Namespaces (K&R); bei `if`, `for`, `while` in derselben |
| `stroustrup`        | in eigener Zeile bei Funktionen; `else` und `catch` beginnen eine neue Zeile                         |
| `allman`            | jede Klammer in eigener Zeile                                                                        |

Alles andere folgt dem LLVM-Stil, mit der Einrückung der Datei
(`editor.tabSize` bei einer neuen Datei). **New Project** legt seine C- und
C++-Dateien mit denselben Klammern an.

### Refaktorisieren

Jede Refaktorisierung zeigt ihre Änderungen, bevor etwas geschrieben wird.
Es gibt vier Wege, eine zu starten:

- Rechtsklick auf einen Namen oder eine Auswahl, dann **Refactor**: Das
  Untermenü enthält, was dort möglich ist, mit den Tastenkürzeln. Die
  Menütaste oder Umschalt+F10 öffnet dasselbe Menü am Cursor. **Extract
  Function…** und **Extract Variable…** sind grau, bis etwas ausgewählt ist.
- **Edit > Refactor > Refactor…** (Strg+Umschalt+R)
  listet, was am Cursor oder an der Auswahl möglich ist, Korrekturen zuerst.
- Die Glühbirne neben der Zeile, oder Strg+., zeigt dieselbe Liste ohne die
  Refaktorisierungen der ganzen Datei.
- **Rename Symbol…** (F2) fragt nach dem neuen Namen.

**Edit > Refactor** enthält immer alle Refaktorisierungen von Opcodes
eigener Engine. Sie berücksichtigen jede Konfiguration des Projekts (Debug,
Release und die anderen mit ihren Defines); ein Name in einem
`#ifdef`-Zweig, der in einer davon abgeschaltet ist, wird also auch
gefunden:

- **Rename Symbol** (F2): den neuen Namen an Ort und Stelle eintippen;
  jede Verwendung ändert sich beim Tippen. **Enter** wendet an, wenn die
  Engine die Änderung als _Safe_ einstuft, **Umschalt+Enter** öffnet die
  Vorschau, **Escape** bricht ab.
- **Rename or Move File…**: eine C/C++-Datei bekommt einen neuen Namen oder
  Ordner; jedes `#include` darauf und jede CMake-Liste, die sie nennt,
  ziehen mit. Auch über **Rename** auf einer Datei im Explorer.
- **Safe Delete** (Alt+Entf): löscht Deklarationen und Definition einer
  Funktion, Variablen oder eines Typs, oder listet auf, wo sie noch
  verwendet werden.
- **Extract Variable…** (Strg+Alt+V): der gewählte Ausdruck wird zu einer
  Variablen.
- **Extract Function…** (Strg+R Strg+M): die gewählten Anweisungen oder der
  Ausdruck werden zu einer Funktion. Variablen, die sie ändern, werden zu
  Referenzparametern (in C zu Zeigern); ein `return` darin funktioniert.
- **Inline** (Strg+R Strg+I): eine lokale Variable, ein `typedef`- oder
  `using`-Alias oder eine freie Funktion wird an jeder Verwendung durch
  ihren Wert, ihren Typ oder ihren Rumpf ersetzt; **Inline Here Only**
  ändert nur die Verwendung am Cursor.
- **Change Signature…** (Strg+R Strg+S): ein Dialog ändert die Parameter
  einer Funktion (Name, Typ, Default, Reihenfolge und für einen neuen
  Parameter den Wert, den die vorhandenen Aufrufe übergeben), ihren
  Rückgabetyp, `const`, `noexcept` und `[[nodiscard]]`. Alle Deklarationen,
  Überschreibungen und Aufrufe folgen; die Vorschau öffnet sich immer.
  Tastatur: Tab wechselt das Feld, Alt+Auf/Ab verschiebt den Parameter,
  Alt+A fügt einen hinzu, Alt+R entfernt ihn, Enter zeigt die Vorschau.
- **Introduce Parameter Object…**: die angekreuzten Parameter kommen in
  eine neue Struktur, die vor der Funktion (oder ihrer Klasse) deklariert
  wird, ihre Defaults als Initialisierer der Member; die Funktion nimmt die
  Struktur an der Stelle des ersten, und jeder Aufruf baut sie:
  `scale(ScaleArgs{2, 3})`.
- **Class Members > Make Static / Make Const**: eine Memberfunktion wird
  `static`, wenn ihr Rumpf `this` nicht verwendet (sonst nennt die Engine
  die erste Verwendung), oder `const` in der ganzen Hierarchie, und nur,
  wenn der Compiler zustimmt: ändert der Rumpf einen Member, wird mit der
  Meldung des Compilers abgelehnt.
- **Class Members > Convert to Free Function / to Member Function**: eine
  Memberfunktion verlässt ihre Klasse, das Objekt wird erster Parameter
  `self` und `o.f(a)` wird `f(o, a)` (verwendet der Rumpf private Member,
  wird abgelehnt; ein `friend` wird nicht ergänzt); umgekehrt zieht eine
  freie Funktion in die Klasse ihres ersten Parameters, `f(o, a)` wird
  `o.f(a)`.
- **Class Members > Encapsulate Field…**: ein Datenmember bekommt Getter
  und Setter (der Dialog benennt sie; ohne Namen kein Setter) und wird
  privat; außerhalb der Klasse wird `o.x` zu `o.x()`, `o.x = v` zu
  `o.setX(v)` und `o.x += v` zu `o.setX(o.x() + v)`. Seine Adresse, eine
  nicht-konstante Referenz darauf und Aggregat-Initialisierung der Klasse
  werden aufgelistet statt geändert.
- **Replace Literal with Constant…**: benennt die Zahl, das Zeichen oder
  den String unter dem Cursor. Der Dialog nimmt Namen, Form (`constexpr`,
  `static const`, `#define`; in C auch `enum` und ab C23 `constexpr`) und
  ob nur dieses Literal, jedes gleiche in der Funktion oder jedes gleiche
  in der Datei ersetzt wird. Ein String wird ein Array, `sizeof` bleibt
  gleich. Ein Name, den die Datei schon kennt, wird abgelehnt.
- **Macros and C Linkage > Macro to Constant… / Macro to Function**: ein
  Objekt-Makro wird eine Konstante (`enum`, `static const` oder
  `constexpr`), ein Funktions-Makro eine `inline`-Funktion (in C `static
inline`) mit den Typen der Argumente aller Aufrufe. Ein Makro in `#if`
  oder `#ifdef`, eines, das ein Argument zuweist, `#`/`##` nutzt oder mit
  verschiedenen Typen aufgerufen wird, wird aufgelistet statt geändert.
- **Macros and C Linkage > Make Definitions File-Local**: `static` für
  jede Funktion und Variable der Quelldatei, die kein Header deklariert
  und keine andere Datei nutzt. **Struct to Opaque Handle…** verschiebt
  die Definition eines Structs aus dem Header in die gleichnamige
  Quelldatei; der Header behält `struct S;` und auf Wunsch `s_create` und
  `s_destroy`. Eine Datei, die ein Feld liest oder die Größe braucht,
  verhindert die Änderung.
- **Macros and C Linkage > Add Const to Pointer Parameters**: jeder
  Zeigerparameter `T *`, über den die Funktion nie schreibt (und den sie
  nicht an etwas weitergibt, das es könnte), wird `const T *`, in jeder
  Deklaration.
- **Class Members > Extract Interface… / Extract Superclass… / Extract
  Class… / Pull Members Up… / Push Members Down…**: ändern die Gestalt
  einer Klasse. Der Dialog listet die Member, die sich verschieben lassen
  (der unter dem Cursor ist angekreuzt). Eine Schnittstelle deklariert die
  gewählten öffentlichen Memberfunktionen rein virtuell, die Klasse erbt
  von ihr und bekommt `override`; eine Oberklasse bekommt die gewählten
  Member; eine extrahierte Klasse wird als Member gehalten (`o.x` wird
  `o.part.x`); Hoch- und Herunterziehen verschiebt Member in die Basis
  bzw. in jede abgeleitete Klasse. Eine verschobene Funktion, die einen
  zurückbleibenden Member nutzt, ein Konstruktor, der ein verschobenes
  Feld initialisiert, und eine Nutzung über die Basis werden aufgelistet
  und verhindern die Änderung.
- **Move Definition to Source**: eine im Header definierte Funktion bekommt
  ihren Rumpf in der passenden Quelldatei (die bei Bedarf angelegt wird);
  der Header behält die Deklaration.
- **Move Definition to Header**: umgekehrt; der Rumpf kommt in die
  Deklaration im Header (eine freie Funktion wird `inline`), mit den
  nötigen `#include`s.
- **Move to File…**: eine freie Funktion oder Klasse zieht in einen anderen
  Header um (der bei Bedarf angelegt wird), ihre Definitionen in dessen
  Quelldatei. Dateien, die sie verwenden, binden den neuen Header ein; der
  alte bindet ihn ein oder deklariert die Klasse vorab, wenn er nur einen
  Zeiger oder eine Referenz braucht.
- **Move to Namespace…**: die Deklarationen einer Funktion oder Klasse
  werden in einen Namespace gesetzt, ihre Verwendungen qualifiziert.
- **Create Matching Header/Source**: zu einer Quelldatei ein Header, der
  ihre Funktionen deklariert; zu einem Header eine Quelldatei, die die
  Rümpfe seiner Inline-Funktionen bekommt.

Eine neue Quelldatei wird in die CMake-Liste eingetragen, die die Dateien
daneben nennt; tut das keine, sagt es die Vorschau, und Sie tragen sie
selbst ein. Kann die Engine eine Refaktorisierung nicht sicher ausführen,
nennt sie den Grund: der Name wird in einem Makro verwendet, ein Template
verwendet ihn über einen abhängigen Namen, der neue Name kollidiert, der
verschobene Code braucht etwas, das zurückbleibt, und so weiter.

**Refactor…** listet außerdem die Refaktorisierungen von clangd:

- Variable oder Funktion extrahieren;
- einen Funktionsrumpf aus der Klasse heraus- oder zurückverschieben;
- `auto` oder ein Makro ausschreiben;
- fehlende `case`-Marken ergänzen;
- eine `using`-Deklaration hinzufügen oder `using namespace` entfernen;
- die speziellen Member deklarieren;
- einen Konstruktor für alle Member erzeugen;
- in ein Raw-String-Literal umwandeln;
- Enums mit Gültigkeitsbereich;
- die Korrekturen für Compiler- und clang-tidy-Warnungen.

Welche angeboten werden, hängt vom Code am Cursor ab.

Die **Refactoring Preview** zeigt:

- den Titel und ein Vertrauens-Abzeichen: _Safe_ (sicher), _Needs review_
  (prüfen) oder _Unsafe_ (unsicher);
- Warnungen und Blocker, die das Anwenden verhindern;
- jede geänderte Datei mit einem Kontrollkästchen pro Änderung, und einen
  Vergleich nebeneinander für die gewählte Datei.

Wer einen Teil einer Refaktorisierung abwählt, die nur als Ganzes
funktioniert, macht sie _Unsafe_. **Apply** ändert alle Dateien in einem
Schritt. Im Editor geöffnete Dateien erhalten die Änderung ungespeichert, wie
jede Bearbeitung. Nicht geöffnete Dateien werden direkt geschrieben.

**Rückgängig:** Direkt nach einer Refaktorisierung macht Strg+Z in einer
geänderten Datei die ganze Refaktorisierung in allen Dateien rückgängig.
**Edit > Refactor > Undo Refactoring** und **Redo Refactoring**
funktionieren jederzeit, solange sich die Dateien seitdem nicht geändert
haben. Hat sich eine Datei nach der Vorschau geändert, bricht das Anwenden
ab und bittet darum, die Refaktorisierung neu zu starten; es wird nichts
geändert.

**Nie geändert werden:**

- Dateien außerhalb des geöffneten Ordners;
- die Header der Toolchain;
- Build-Ausgaben: `build`, `cmake-build-*` und jeder Ordner mit einer
  `CMakeCache.txt`;
- generierte Dateien: solche, deren erste Zeilen das sagen (`DO NOT EDIT`,
  `@generated` oder der Kopf, den Bison, flex, Qts moc oder uic schreiben).
  Ändern Sie stattdessen die Eingabe des Generators;
- Vendor-Ordner: standardmäßig `third_party`, `external` und `vendor`.
  Weitere legt `refactor.excludedDirs` fest, oder `[paths] excluded` in
  `.opcode/refactor.toml` im Projekt.

Die Refaktorisierungs-Engine (`opcode-refactord`) parst das Ergebnis, bevor
Sie es anwenden. Fehler, die die Änderung hinzufügen würde, erscheinen als
Warnungen, und das Abzeichen zeigt _Needs review_. Ist die Engine nicht
installiert oder gestoppt, funktionieren Refaktorisierungen trotzdem,
ungeprüft. **Edit > Refactor > Restart Refactoring Engine**
startet sie nach wiederholten Abstürzen neu.

**Nach dem Anwenden** baut eine Umbenennung, ein Extract Function oder ein
Verschieben das Projekt (CMake- und Makefile-Projekte) und vergleicht mit
dem letzten Build. Ein neuer Fehler oder ein Test, der jetzt fehlschlägt,
erscheint neben dem Vergleich, mit **Roll back** (jede Datei wie vorher) und
**Keep**. `refactor.verifyAfterApply` auf `false` schaltet das ab. Vor einer
Refaktorisierung, die fünf oder mehr Dateien ändert
(`refactor.checkpointFiles`), während das Git-Arbeitsverzeichnis
nicht committete Änderungen hat, bietet Opcode einen Sicherungspunkt an: einen
Stash-Eintrag oder einen WIP-Commit.

### Assembler

NASM und GAS (Intel und AT&T) werden nach Bedeutung eingefärbt:
Befehlsfamilie (Datentransfer, Arithmetik, Kontrollfluss, SIMD, …),
Registerklasse, Direktiven, Labels, Direktwerte und Speicheroperanden.
**asm-lsp** ergänzt Gehe zu Definition, Verweise und Dokumentsymbole für
Labels und Makros.

![Instruction Docs neben einer NASM-Datei](images/asm-docs.png)

Der Bereich **Instruction Docs** (Strg+K Strg+I) folgt dem Cursor. Zum
Befehl unter dem Cursor zeigt er:

- Name, Kategorie und ISA-Erweiterung sowie eine kurze Beschreibung;
- alle **Forms** (Operandenkombinationen), auch APX-Formen, wo es sie gibt;
- die **Flags**, die der Befehl liest und schreibt;
- die **Requirements**: ISA-Sets und die zu prüfenden CPUID-Bits;
- **This line in AT&T syntax** (bzw. Intel in einer AT&T-Datei).

Die Daten stammen aus Intels XED-Tabellen (Apache-2.0), die Beschreibungen
sind Opcodes eigene. Latenz- und Durchsatztabellen sind nicht enthalten
(ihre einzige offene Quelle hat keine Lizenz); der Bereich verlinkt
stattdessen auf uops.info.

![Hover über einem Befehl](images/asm-hover.png)

Beim Überfahren eines Befehls mit der Maus erscheint
dieselbe Information in Kurzform, samt Übersetzung der Zeile in die andere
Syntax. Aliasse werden aufgelöst: `jne` zeigt `jnz`.

**Convert GAS File (Intel ↔ AT&T)** schreibt eine ganze GAS-Datei in die
andere Syntax um, **Convert Selection (Intel ↔ AT&T)** nur die markierten Zeilen.

### Der Explorer

Rechtsklick auf eine Datei oder einen Ordner, oder die Menütaste bzw.
Umschalt+F10 auf dem ausgewählten Eintrag: **New File…** und **New
Folder…** (in diesem Ordner oder neben der Datei), **Rename…** (F2),
**Delete** (Entf, in den Papierkorb), **Copy Full Path**, **Copy Relative
Path**, **Open in File Explorer** und **Open in Terminal**. Unterhalb der
Dateien gilt das Menü für den geöffneten Ordner.

### Suchen und Finden

- **Go to File** (Strg+P): unscharfe Suche über die Dateien des Ordners.
- **Search** (Strg+Umschalt+F): Text, ganze Wörter oder reguläre Ausdrücke,
  mit Ein- und Ausschlussmustern. `.gitignore` wird beachtet. Die Treffer
  sind nach Datei gruppiert; ein Klick springt an die Stelle.
- Symbole der aktuellen Datei: Strg+Umschalt+O. Zu einer Zeile springen:
  Klick auf die Cursorposition (_Ln 16, Col 1_) in der Statusleiste.

![Suchergebnisse für „rsp“ und ein Programmlauf im Terminal](images/terminal.png)

### Terminal

**Terminal** (Strg+\`) öffnet PowerShell im Projektordner, **New Terminal**
(Strg+Umschalt+\`) ein weiteres. **Open MSYS2 Shell** öffnet eine Shell in
der validierten Toolchain-Umgebung (deren Werkzeuge zuerst im PATH,
Variablen anderer Compiler entfernt). Das normale Terminal behält Ihre
eigene Umgebung.

## 6. Erstellen und Ausführen

| Aktion                       | Standard-Tastenkürzel |
| ---------------------------- | --------------------- |
| Build                        | Strg+Umschalt+B, F7   |
| Nur die aktuelle Datei bauen | Strg+F7               |
| Neu erstellen (Rebuild)      | Strg+Alt+F7           |
| Ohne Debugger starten        | Strg+F5               |
| Build abbrechen              | Strg+Pause            |

Ein Build konfiguriert CMake bei Bedarf (mit dem Preset für die gewählte
Architektur und Konfiguration) und baut dann mit Ninja. Eine einzelne Datei
ohne Projekt wird direkt übersetzt.

### Build-Log

Das Panel **Build** zeigt den letzten Build, gegliedert nach Schritten:
_Configure_, _Build_ und ein Abschnitt pro Target. Jeder Abschnitt lässt sich
einklappen. Die erste Zeile jedes Schritts ist der genaue Befehl, der lief;
Sie können ihn also in einer Shell wiederholen. Jeder Compilerfehler und
jede Warnung ist ein Link auf die Zeile. Die Kopfzeile zeigt Ergebnis und
Dauer (_Succeeded in 2.6 s_); **Slowest files** listet die Dateien, deren
Übersetzung am längsten dauerte.

### Probleme

![Ein Compilerfehler in Problems und im Editor](images/problems.png)

Compilerfehler und die Diagnosen von clangd erscheinen auch unter
**Problems** (Strg+Umschalt+M), nach Datei gruppiert, mit Quelle (_clang_,
_gcc_) und Position. Im Editor sind sie unterstrichen und in der
Bildlaufleiste markiert. Diagnosen mit automatischer Korrektur tragen den
Zusatz _fix available_: Drücken Sie Strg+. in der Zeile.

### Ausführen

**Run-Profile** (Statusleiste) legen fest, was Strg+F5 startet: das
Programm, seine Tests oder ein anderes Target, mit Argumenten und
Arbeitsordner. Programme laufen im Terminal mit den DLLs der Toolchain im
PATH und starten daher, ohne dass Laufzeit-DLLs daneben kopiert werden
müssen. Der Terminal-Reiter trägt den Namen des Profils und zeigt am Ende
den Exit-Code.

Ein Profil kann mit `"before"` ein anderes Profil nennen, das zuerst
startet, so wie der **Client** der Vorlage ASIO-Echo den **Server**. Run und
Start Debugging starten den Server in einem eigenen Terminal, danach den
Client. Läuft der Server von einem früheren Start noch, wird er nicht erneut
gestartet.

## 7. Die Ausgabe untersuchen

### Assembler-Ausgabe

![Assembler-Ausgabe von main.cpp](images/assembly-output.png)

**View Assembly Output** übersetzt die aktuelle C- oder C++-Datei mit
denselben Optionen wie der Build (`-S -fverbose-asm`) und zeigt das Ergebnis
neben dem Quelltext. Die Zeile über dem Listing ist der genaue
Compileraufruf. Der Befehl steht im Menü **Build** und im Kontextmenü des
Editors.

- **Intel / AT&T** wechselt die Syntax.
- **Hide debug directives** blendet `.loc`, `.cfi_*`, Debug-Labels und die
  DWARF-Abschnitte aus (die `.seh_*`-Unwind-Direktiven bleiben, sie sind
  unter Windows wichtig).
- Kommentare ordnen jeden Block Ihren Quellzeilen zu.
- **Refresh** übersetzt nach einer Änderung neu.
- **Save as GAS file…** speichert das Listing als `.S`-Datei, die Sie
  assemblieren und verändern können.

**View Preprocessed Output** zeigt die Datei nach dem Präprozessor (alle
Includes und Makros aufgelöst).

### Objekt-/PE-Informationen

![Objektinfo: die Abschnitte des erstellten Programms](images/object-info.png)

**View Object/PE Info** öffnet jede erstellte `.exe`, `.dll` oder `.o` (bei
mehreren Ausgaben fragt Opcode, welche). Reiter:

- **Headers**: Maschine, Subsystem, Einsprungpunkt, Image-Basis,
  DLL-Eigenschaften, Zeitstempel.
- **Sections**: Name, Größe, virtuelle Adresse, Dateioffset und Flags jedes
  Abschnitts (`.text`, `.data`, `.pdata`/`.xdata` mit den Unwind-Daten, die
  DWARF-Abschnitte `.debug_*`, …).
- **Imports** nach DLL gruppiert, **Exports** und **Symbols**.

Das Feld **Filter** schränkt jeden Reiter ein.

## 8. Debuggen

F5 baut das Projekt und startet es unter GDB. Haltepunkte (F9) funktionieren
in C-, C++-, NASM- und GAS-Quellen; NASM erhält die Debug-Informationen auf
Quelltextebene von Opcode (NASM selbst kann für Windows kein DWARF
schreiben). Auch das Kontextmenü des Editors enthält **Toggle Breakpoint**
und, solange das Programm angehalten ist, **Run to Cursor** und **Set Next
Statement** für die Zeile unter der Maus.

| Aktion                                       | Tastenkürzel                            |
| -------------------------------------------- | --------------------------------------- |
| Fortsetzen / starten                         | F5                                      |
| Prozedurschritt / Einzelschritt / Rücksprung | F10 / F11 / Umschalt+F11                |
| Schrittweise pro Maschinenbefehl             | Strg+Alt+I (oder **asm**), dann F10/F11 |
| Bis Cursor ausführen                         | Strg+F10                                |
| Nächste Anweisung festlegen                  | Strg+Umschalt+F10                       |
| Anhalten / beenden / neu starten             | F6 / Umschalt+F5 / Strg+Umschalt+F5     |

### Die Symbolleisten zum Starten und Debuggen

![Die Symbolleisten, während das Programm angehalten ist](images/debug-toolbar.png)

Zum Starten und Debuggen dienen die Standard- und die Debug-Symbolleiste
unter der Menüleiste (und das Menü **Debug**), von links:

| Element                                    | Wirkung                                                                                                                                                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Run-Profil** (_Demo_)                    | Welches Programm Start und Run starten (**Select Run Profile**).                                                                                                                                                                      |
| **Programmargumente**                      | Die Befehlszeile für das Programm, etwa `--count 10 "meine datei.txt"`: Leerzeichen trennen Argumente, doppelte Anführungszeichen halten Leerzeichen in einem Argument. Leer heißt: die Argumente des Run-Profils (grau als Hinweis). |
| **Start** / **Continue** (F5)              | Baut und startet unter GDB; im angehaltenen Zustand geht es weiter.                                                                                                                                                                   |
| **▾** daneben                              | Start Debugging, Start and Stop at main, Run Without Debugging, Attach to Process….                                                                                                                                                   |
| **Ohne Debugger starten** (Strg+F5)        | Baut und startet das Programm in einem Terminal, mit denselben Argumenten.                                                                                                                                                            |
| **Break All**, **Stop**, **Restart**       | Ein laufendes Programm anhalten; die Sitzung beenden; beenden und neu starten (mit den aktuellen Argumenten).                                                                                                                         |
| **Step Over**, **Step Into**, **Step Out** | Prozedurschritt, Einzelschritt, Rücksprung: eine Zeile (oder ein Maschinenbefehl) nach dem anderen.                                                                                                                                   |
| **Run to Cursor**                          | Läuft bis zur Zeile mit dem Editor-Cursor.                                                                                                                                                                                            |
| **asm**                                    | Schritte pro Maschinenbefehl statt pro Zeile (öffnet die Disassembly).                                                                                                                                                                |
| **Windows**                                | Öffnet die Debug-Fenster: Call Stack, Variables, Watch, Breakpoints, Registers, Disassembly, Memory, Raw Stack, Modules, Debug Console.                                                                                               |
| Zustand (Titelleiste)                      | _Debugging · Running_ oder _Debugging · Paused (breakpoint)_ neben dem Ordnernamen; bei einer Ausnahme nennt der Tooltip den Grund.                                                                                                   |

Schaltflächen, die im aktuellen Zustand nichts bewirken, sind abgeblendet.
Der Tooltip einer Schaltfläche nennt Namen und Tastenkürzel. Die Argumente
merkt sich Opcode je Projekt und Run-Profil; sie gelten ab dem nächsten
Programmstart, und die Debug Console gibt sie aus (_Arguments: --count 10_).
**Debug > Program Arguments…** tut dasselbe wie das Feld.

### Das Debug-Layout

Wie in Visual Studio hat das Debuggen ein **eigenes Fensterlayout**. Beim
Start einer Sitzung wechselt Opcode dorthin: Variables und Watch, die Debug
Console und der Output (mit Build-Log, Problems und Terminal) stehen im
unteren Dock **nebeneinander**, Call Stack und Breakpoints über Registers im
rechten Dock. Jedes ist eine eigene Reitergruppe, deshalb bleibt der Output
beim Schrittbetrieb sichtbar. Endet die Sitzung, kommt das vorherige Layout
zurück. Beide Layouts merken sich jede Änderung: Ein Fenster, das Sie beim
Debuggen verschieben oder schließen, ist beim nächsten Debuggen dort, wo Sie
es gelassen haben. **Window > Reset Window Layout** setzt das gerade
angezeigte Layout zurück.

Läuft das Programm bis zum Ende durch, bleibt die **Debug Console** mit seiner
Ausgabe und dem Exit-Code vorne. Dort steht auch jeder Haltepunkt, der nie
gebunden wurde (GDB fand für seine Zeile keinen Code im Programm); ein Lauf,
der nicht anhält, sagt also, warum. Haltepunkte funktionieren auch in einer
Datei, die über einen Link oder eine Junction auf einen anderen Ordner oder
ein anderes Laufwerk geöffnet wurde (`F:\src` → `E:\src`): Opcode gibt GDB
den echten Pfad, der auch in den Debug-Infos steht.

### An einem Haltepunkt angehalten

![Angehalten an einem Haltepunkt in main.cpp](images/debug-stopped.png)

Hält das Programm an, wird die aktuelle Zeile hervorgehoben und am Rand mit
einem Pfeil markiert. Beim ersten Halt öffnen sich **Call Stack** (rechts)
und **Variables** (unten); danach lässt Opcode die Anordnung so, wie Sie sie
eingerichtet haben. Jedes Debug-Fenster ist ein normales Panel: Ziehen Sie
seinen Reiter an eine andere Stelle, dann bleibt es dort.

- **Call Stack**: die Frames des gewählten Threads; ein Klick zeigt Quelltext
  und Variablen des Frames. Bei mehreren Threads wählen Sie den Thread;
  **Freeze other threads** hält die anderen an, während Sie schrittweise
  ausführen.
- **Variables**: Argumente, lokale Variablen und Register des gewählten
  Frames. Was Sie auf- oder zuklappen, bleibt beim Schrittbetrieb so.
- **Watch**: Ausdrücke, die bei jedem Halt ausgewertet werden (**+ Add
  expression**).
- **Breakpoints**: alle Haltepunkte mit Ein/Aus-Kästchen. Die Schaltfläche
  **≡** neben einem Haltepunkt gibt ihm eine **Bedingung** (`i == 7`), eine
  **Trefferzahl** oder eine **Log-Meldung** (ein Logpoint gibt aus, statt
  anzuhalten). **C++ exceptions: when thrown / when caught** hält bei
  Ausnahmen an. **+ Function** und **+ Data breakpoint** halten an einer
  Funktion (per Name) bzw. wenn sich eine Speicherstelle ändert. Ein
  Haltepunkt, der nicht gesetzt werden kann (kein Code in dieser Zeile), wird
  hohl mit Begründung angezeigt. Dieses Fenster funktioniert auch ohne
  laufende Debug-Sitzung.
- **Modules**: geladene DLLs mit dem Status ihrer Debug-Symbole.

Die **Debug Console** zeigt die Ausgabe des Programms und nimmt an der
Eingabeaufforderung `(gdb)` GDB-Befehle an, etwa `print values[0]` oder
`x/8gx $rsp`. Die Ausgabe erscheint, sobald das Programm sie schreibt, auch
ohne Zeilenumbruch; `\b` und `\r` wirken wie in einem Konsolenfenster. Text
wird als UTF-8 gelesen, sonst in der Windows-Codepage.

### In Assembler-Code springen, Register

![Schritt pro Maschinenbefehl in sum.asm, mit Registern](images/debug-registers.png)

**Step Into** (F11) auf einem Aufruf einer Assembler-Funktion springt in die
NASM- oder GAS-Quelle, und der Aufrufstapel bleibt korrekt (_map_sum_nasm_
über _main_), dank der Unwind-Daten in den Vorlagen. Schalten Sie den
**Schritt pro Maschinenbefehl** ein (Strg+Alt+I oder die Schaltfläche
**asm**), dann führen F10/F11 jeweils einen Maschinenbefehl aus.

Die Ansicht **Registers** (**Show Registers**) zeigt die Allzweck-, Segment-,
x87/FPU- und SIMD-Register. Register, die sich beim letzten Schritt geändert
haben, sind hervorgehoben (hier `rsp` und `rip` nach einem `push`).
**eflags** wird in die einzelnen Flags zerlegt, gesetzte Flags sind
hervorgehoben. **SIMD lanes** zeigt XMM/YMM/ZMM-Register in Lanes des
gewählten Typs (i8 … i64, f32, f64). **Step history** behält die Werte der
vorherigen Schritte. Ein Doppelklick auf einen Wert ändert ihn.

### Disassembly

![Disassembly mit eingeblendetem Quelltext](images/debug-disassembly.png)

**Show Disassembly** zeigt den Maschinencode um den aktuellen Befehl, mit
eingeblendeten Quellzeilen (_sum.asm:34_). Jede Zeile enthält Adresse,
Befehlsbytes und Befehl; der aktuelle ist mit dem Pfeil markiert. Linien am
linken Rand zeigen Sprünge und ihre Ziele. **Intel / AT&T** wechselt die
Syntax; **Step by instruction** ist derselbe Schalter wie in der
Symbolleiste. Ein Klick in den Rand setzt einen Haltepunkt auf einen
Maschinenbefehl.

### Speicher

![Die Ansicht Memory bei rsp](images/debug-memory.png)

**Memory** zeigt den Speicher an einer Adresse oder einem Ausdruck (`$rsp`,
`&values[0]`, eine Zahl). Wählen Sie das Format (Hex-Bytes, Hex 16/32/64 Bit,
32 Bit mit oder ohne Vorzeichen, Float, Double; die ASCII-Spalte steht immer
daneben), blättern Sie mit den Pfeilen und sehen Sie, in welchem Bereich die
Adresse liegt (_thread stack_, Abschnitt eines Moduls, Heap). Ein Doppelklick
auf eine Zelle ändert sie; die Änderung wird sofort in das Programm
geschrieben.

### Roher Stack

![Der rohe Stack, nach Frames beschriftet](images/debug-raw-stack.png)

**Raw Stack** zeigt den Stack als 8-Byte-Einträge ab `rsp` aufwärts, nach
Frames gruppiert, mit der Bedeutung jedes Eintrags: **Rücksprungadresse**
(mit Funktion), **gesicherte Register** (_saved rbx_, _saved rsi_), der
32 Byte große **Shadow Space**, den die Win64-ABI für jeden Aufruf
reserviert, und Zeiger in Code (_→ ucrtbase!…_). So prüfen Sie am
schnellsten einen handgeschriebenen Prolog.

### Weiteres

- **Start Debugging and Stop at main** (**▾** in der Symbolleiste) hält in
  der ersten Zeile von `main`.
- **Attach to Process…** (**▾** in der Symbolleiste) hängt GDB an ein laufendes Programm (für Dienste,
  die als LocalSystem laufen, muss Opcode als Administrator laufen).
- **Just My Code** (standardmäßig an) überspringt beim Schrittbetrieb die
  C-Laufzeit und die System-Header.
- Programme, die Tastatureingaben lesen, sollten `debug.externalConsole`
  verwenden; sie laufen dann in einem eigenen Konsolenfenster.
- Windows-Ausnahmen (Zugriffsverletzung, ungültiger Befehl, Division durch
  null) halten das Programm an der Stelle an, an der sie auftreten. Volle
  SEH-Filterung ist über GDB nicht verfügbar.

## 9. Pakete

![Das Paket-Panel bei der Suche nach „json“](images/packages.png)

**Packages** (View > Packages) durchsucht **MSYS2** und **vcpkg** gemeinsam.
Jeder Treffer zeigt Name, Version, Quelle (_MSYS2_, _vcpkg_), eine
Kurzbeschreibung und Markierungen: _installed_ (schon auf diesem Rechner)
und _essential_ (eine bekannte Bibliothek, die Opcode empfiehlt). Ein Klick
auf den Namen zeigt Details (Lizenz, Abhängigkeiten, Größe). Die Auswahlliste
beschränkt die Suche auf eine Quelle.

**Add** installiert das Paket und zeigt die Änderung an `CMakeLists.txt` (und
bei vcpkg-Paketen an `vcpkg.json`) als Diff in **Review Changes**; geschrieben
wird erst, wenn Sie auf **Apply** klicken. Das Projekt merkt sich seine
Pakete in `opcode.project.json`; auf einem anderen Rechner installiert
**Restore Project Packages** sie. vcpkg wird auf Wunsch nach
`%LOCALAPPDATA%\Opcode\vcpkg` installiert.

MSYS2 hat Vorrang, weil seine Pakete vorgebaut sind und schnell installiert
werden. Bibliotheken ohne MSYS2-Paket (etwa Dear ImGui, magic_enum,
cpp-httplib) kommen aus vcpkg. Ein Projekt, das feste Versionen braucht,
verwendet vcpkg mit einer `builtin-baseline` in `vcpkg.json`.

Der Reiter **Assembly** installiert Makrobibliotheken aus Opcodes Registry
(`opcode-nasm-win64`, `opcode-gas-win64` mit Makros für Windows-Unwind-Daten,
NASMX) und trägt ihre Include-Ordner in CMake ein. **Search GitHub** listet
weitere Assembler-Repositories; sie sind als ungeprüft markiert,
Repositories ohne Lizenz lassen sich nicht hinzufügen, und ein hinzugefügtes
Repository wird auf seinen aktuellen Commit festgelegt.

![Include Paths & Libraries](images/include-paths.png)

**Include Paths & Libraries** zeigt je Target, womit es übersetzt und gelinkt
wird und woher jeder Eintrag stammt: _CMake_ (Ihre `CMakeLists.txt`),
_toolchain_ (Standardvorgaben des Compilers) oder ein Paket. **Add include
folder…** und **Add library…** schreiben die Änderung in `CMakeLists.txt`
(ebenfalls als Diff zur Prüfung).

## 10. Claude

Das Panel **Claude** verwendet Ihr eigenes Claude Code: Opcode startet es und
spricht mit ihm, sieht aber nie Ihre Zugangsdaten. Fehlt Claude Code, zeigt
**Install Claude Code** den Installationsbefehl von Anthropic und führt ihn
nach Ihrer Bestätigung in einem Terminal aus; **Sign In** öffnet Claude Code
zur Anmeldung.

![Claude erklärt eine Assembler-Funktion](images/claude.png)

Beginnen Sie ein Gespräch mit **New Chat** oder fragen Sie gezielt:

- **Ask Claude about This Selection**: der markierte Code;
- **Ask Claude about This Compiler Error**: ein Fehler samt Kontext;
- **Ask Claude about This Crash**: Haltestelle, Register und Disassembly;
- **Explain This Instruction Sequence**: Zeile für Zeile;
- **Convert This NASM Code to GAS (or Back)**.

Die Kopfzeile zeigt den Zustand der Sitzung (_working_, _idle_), das Modell
und die bisherigen Kosten. Werkzeugaufrufe von Claude stehen im Verlauf
(hier _Read_ von `sum.asm`). Über Opcodes Werkzeuge sieht Claude Ihre
Editoren, Diagnosen, das Build-Log und den Debugger-Zustand. Alles, was
etwas verändert, fragt vorher: **Allow**, **Allow for this session** oder
**Deny**. Folgefragen schreiben Sie in das Feld unten (Strg+Eingabe sendet).
Die Auswahlliste oben wechselt zwischen Gesprächen.

## 11. Plugins

![Das Panel Plugins](images/plugins.png)

Das Panel **Plugins** (Strg+Umschalt+X) listet mitgelieferte, installierte und
in Entwicklung befindliche Plugins. Jede Karte zeigt Version, Herkunft
(_bundled_, _installed_, _dev_), Status (_active_; _not activated_ bis zur
ersten Verwendung; _contributions only_ bei Plugins ohne Code; oder den
Fehler) und den Zeitbedarf (_activated in 70 ms · busy 19 ms in 15 calls_).
Schaltflächen: **Reload**, **Tests** (führt die Tests des Plugins aus),
**Log**, **Disable** / **Enable**, **Delete**.

**Disable** behält ein Plugin, hält es aber an. **Delete** entfernt ein
installiertes oder in Entwicklung befindliches Plugin endgültig: Nach Ihrer
Bestätigung wandern sein Ordner und seine gespeicherten Daten in den
Papierkorb, seine Freigabe wird zurückgenommen, seine Fenster schließen sich
und die Liste wird aktualisiert. Mitgelieferte Plugins gehören zu Opcode und
lassen sich nicht löschen (die Schaltfläche ist ausgegraut); deaktivieren Sie
sie stattdessen.

Installieren Sie ein Plugin aus einer `.opx`-Datei (Schaltfläche oben), von
einer URL (**Install Plugin from URL…**) oder aus einem Git-Repository
(**Install Plugin from Git Repository…**). Ein Plugin, das Dateien lesen,
Programme starten, das Netzwerk nutzen, den Debugger lesen oder Text ändern
will, fragt vor dem ersten Start nach Ihrer Zustimmung. **Bisect Plugins**
findet das Plugin hinter einem Problem, indem es jeweils die Hälfte der
Plugins abschaltet.

### Neues Plugin mit Claude

![New Plugin with Claude](images/new-plugin.png)

Beschreiben Sie, was das Plugin tun soll (oder klicken Sie auf eines der
Beispiele), geben Sie ihm eine ID und kreuzen Sie bei Bedarf die erwarteten
Bestandteile an (panel, command, language, toolchain, template, status bar
item, hover/completion). **Build it with Claude** startet Claude Code im
eigenen Arbeitsordner des Plugins. Claude schreibt das Plugin, lädt es in
Opcode, führt seine Prüfungen aus und korrigiert es, bis es fehlerfrei läuft;
Sie verfolgen den Fortschritt. Probieren Sie das Plugin aus, sehen Sie sich
die erzeugten Dateien an (Reiter **Files**) und wählen Sie dann **Keep**,
**Revise** oder **Discard**.

Mit **Let Claude load, reload and test this plugin without asking each
time** fragen diese Schritte in der laufenden Sitzung nicht jedes Mal nach.
Die eigenen Berechtigungen des Plugins brauchen trotzdem Ihre Zustimmung.

Wie man Plugins von Hand schreibt, steht in
[`PLUGIN_GUIDE.md`](PLUGIN_GUIDE.md).

## 12. Darstellung und Barrierefreiheit

### Farbschemata

![Ein Farbschema auswählen](images/themes.png)

**Color Theme** (Strg+K Strg+T) listet die mitgelieferten Schemata: Opcode
Dark und Light, Solarized Dark und Light, Nord, Gruvbox Dark, Dracula,
One Dark und Tokyo Night (jeweils im Stil des Originals) sowie High
Contrast. Mit den Pfeiltasten sehen Sie eine Vorschau, Eingabe übernimmt,
Esc kehrt zurück. Jedes Schema färbt Assembler nach Befehlsfamilie,
Registerklasse, Direktiven, Labels, Direktwerten und Speicheroperanden und
erfüllt den WCAG-AA-Kontrast.

| Opcode Light                                   | High Contrast                                           |
| ---------------------------------------------- | ------------------------------------------------------- |
| ![Schema Opcode Light](images/theme-light.png) | ![Schema High Contrast](images/theme-high-contrast.png) |

Der **Kontrastmodus** von Windows schaltet Opcode automatisch auf sein
Schema High Contrast um (Einstellung `workbench.autoHighContrast`).

### Theme Editor

![Der Live-Theme-Editor](images/theme-editor.png)

**Edit Theme (live)** beginnt mit dem aktuellen Schema. Jede Farbe
(Flächen, Text, Akzente, Syntax, Assembler-Rollen, …) hat einen Farbwähler
und ein Hex-Feld; Änderungen wirken sofort überall, und zu jeder Textfarbe
steht ihr Kontrastverhältnis. **Filter** findet Farben, **Kind** legt dunkel
oder hell fest (das bestimmt auch den Fensterhintergrund), **Revert preview**
verwirft die Änderungen, **Export as theme plugin** speichert das Ergebnis
als Plugin zum Weitergeben. **Import Theme** liest Schemata von VS Code
(`.json`) und TextMate (`.tmTheme`); fehlende Farben kommen aus dem
Basisschema.

### Weitere Optionen

- **Zoom** 50–300 % (Strg+= / Strg+- / Strg+0).
- Schriften für Oberfläche und Code sind Einstellungen; JetBrains Mono ist
  enthalten und Standard für Code, Ligaturen lassen sich abschalten.
- Fensterhintergrund (`window.material`): Mica, Acrylic oder keiner.
- Animationen folgen der Windows-Einstellung „Animationen reduzieren“.
- Alles ist per Tastatur bedienbar; Bildschirmleser erhalten für jedes
  Bedienelement eine Beschriftung. Ein Reiter mit Fokus schließt mit
  **Entf**.

## 13. Tastenkürzel

![Keyboard Shortcuts](images/keyboard-shortcuts.png)

**Keyboard Shortcuts** (Strg+K Strg+S) listet alle Befehle mit Kategorie,
ID, Tastenkürzeln und deren Herkunft (_default_, ein Plugin wie _asm-docs_
oder _user_).

- **Keymap** wählt eine Vorlage: Opcodes Standard, **Visual Studio**-Stil
  oder **VS Code**-Stil.
- **Search commands or keys** filtert nach Name, ID oder Taste.
- **Change** nimmt neue Tasten auf: Drücken Sie sie (zwei Kombinationen
  nacheinander ergeben einen Akkord wie Strg+K Strg+T). Gehören die Tasten
  schon zu einem anderen Befehl, sagt Opcode das, bevor Sie sie zuweisen.
  **Add** gibt einem Befehl ohne Kürzel eines, **Remove** entfernt eines,
  **Reset** stellt die Vorlage wieder her.
- **Conflicts only** zeigt Tasten, die mehreren Befehlen zugeordnet sind.

Ihre Änderungen werden über der Vorlage in der Einstellung
`keyboard.bindings` gespeichert. Tastenkürzel beziehen sich wie in VS Code
auf die Position der Tasten und bleiben daher beim Wechsel des
Tastaturlayouts gleich. Auf einer deutschen Tastatur liegt Strg+\` deshalb
auf der Taste links neben der 1 (^).

## 14. Einstellungen

![Settings](images/settings.png)

**Settings** (Strg+,) listet alle Einstellungen, nach Bereichen gruppiert,
mit Titel, Beschreibung und ID (`asmDocs.followCursor`). Schalter,
Auswahllisten und Textfelder ändern den Wert sofort. **Search settings**
filtert nach beliebigen Wörtern. Plugins bringen eigene Einstellungen mit.
Alles wird in `%APPDATA%\Opcode\settings.json` gespeichert, das Sie auch von
Hand bearbeiten können.

## 15. Updates

Ist `updates.endpoint` auf eine Update-URL gesetzt, prüft Opcode beim Start
auf Updates, und **Check for Updates** (Help) prüft jederzeit. Updates werden
heruntergeladen, ihre Signatur wird gegen Opcodes Schlüssel geprüft, und
nach Ihrer Bestätigung werden sie installiert; Opcode startet dann in der
neuen Version. Update-Adressen müssen HTTPS verwenden.

## 16. Wo was liegt

| Was                       | Wo                                              |
| ------------------------- | ----------------------------------------------- |
| Einstellungen, Toolchains | `%APPDATA%\Opcode\`                             |
| Installierte Plugins      | `%APPDATA%\Opcode\plugins\`                     |
| Plugins in Entwicklung    | `%APPDATA%\Opcode\plugins-dev\`                 |
| Logdateien                | `%LOCALAPPDATA%\Opcode\logs\`                   |
| vcpkg, Assembler-Pakete   | `%LOCALAPPDATA%\Opcode\vcpkg\`, `asm-packages\` |

## 17. Fehlerbehebung

- **Ein Build findet den Compiler nicht**: Öffnen Sie Toolchain Setup; es
  prüft die Toolchain und schlägt Lösungen vor.
- **clangd meldet falsche Fehler**: Bauen Sie einmal (clangd liest die
  Compile-Befehle des Builds); bei Bedarf **Restart Language Servers**.
- **Der Debugger hält nicht am Haltepunkt**: Bauen Sie die Konfiguration
  Debug oder RelWithDebInfo; ein hohler Haltepunkt nennt den Grund, warum er
  nicht gesetzt werden konnte.
- **Ein Plugin verhält sich falsch**: **Show Plugin Log**, **Reload Plugin**
  oder **Bisect Plugins**.
- **Anderes**: Das Panel **Output** (Strg+Umschalt+U) enthält Opcodes Log;
  die Logdateien liegen in `%LOCALAPPDATA%\Opcode\logs\`.

## 18. Was Opcode über das Netzwerk sendet

Nichts, solange Sie keine Funktion nutzen, die das Netzwerk braucht:
Installation von Toolchains und Paketen (MSYS2, winget, vcpkg,
GitHub-Releases), die Registry für Assembler-Pakete und die GitHub-Suche (nur
Ihre Suchbegriffe), Update-Prüfungen (wenn Sie eine Adresse eingetragen
haben), Plugins, die Sie von einer URL oder aus Git installieren, und Claude
Code (das selbst mit Anthropic kommuniziert).
