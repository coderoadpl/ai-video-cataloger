export type Locale = "en" | "pl";
export type Dictionary = ReturnType<typeof getDict>;

export function getDict(locale: Locale) {
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  return {
    locale,
    metadata: {
      title: t(
        "AI Video Cataloger — Find videos and photos on your Mac",
        "AI Video Cataloger — Znajduj filmy i zdjęcia na Macu",
      ),
      description: t(
        "Search videos and RAW photos by scene, speech, person or place. Rename clips by content and keep your catalog on your Mac.",
        "Szukaj filmów i zdjęć RAW po scenach, słowach, osobach i miejscach. Nadawaj filmom nazwy na podstawie treści. Katalog zostaje na Macu.",
      ),
    },
    nav: {
      label: t("Main", "Główna nawigacja"),
      useCases: t("Use cases", "Zastosowania"),
      compare: t("Compare", "Porównania"),
      faq: "FAQ",
      blog: "Blog",
    },
    language: t("Language", "Język"),
    theme: t("Switch light or dark mode", "Przełącz jasny lub ciemny motyw"),
    menu: "Menu",
    download: t("Download for Mac", "Pobierz na Maca"),
    beta: t("Free beta", "Bezpłatna beta"),
    install: t("First launch", "Pierwsze uruchomienie"),
    hero: {
      title: [t("Find the shot", "Znajdź kadr,"), t("you remember.", "który pamiętasz.")],
      intro: t(
        "Search your videos and photos by scene, spoken word or face. Build a single library on your Mac, even across external drives.",
        "Pamiętasz scenę, słowa albo twarz? AI Video Cataloger opisuje filmy i zdjęcia, żeby łatwo było je znaleźć na Macu.",
      ),
      action: t("Explore the app", "Zobacz, jak działa"),
      examples: t("Video rename examples", "Przykłady zmiany nazw filmów"),
      previous: t("Previous clip", "Poprzedni film"),
      next: t("Next clip", "Następny film"),
      clips: [
        t("Jellyfish", "Meduza"),
        t("Mountain lake", "Górskie jezioro"),
        t("Canyon road", "Droga przez kanion"),
        t("City traffic", "Ruch uliczny"),
        t("Forest river", "Rzeka w lesie"),
        t("Sunset", "Zachód słońca"),
        t("Coastal village", "Nadmorskie miasteczko"),
        t("Starry night", "Gwiaździsta noc"),
      ],
    },
    illustrative: t("Illustrative example · sample catalog", "Symulacja na przykładowych plikach"),
    inside: t("See what your catalog could look like.", "Zobacz, jak może wyglądać twój katalog."),
    offline: {
      title: t("Your Mac can do it all offline.", "Do analizy wystarczy twój Mac."),
      body: t(
        "Download the models once. Then even without a connection, Ollama can describe your photos and videos and Whisper can transcribe the audio. No frames or recordings go to a cloud service. There’s no API bill.",
        "Pobierz modele raz, a potem możesz pracować nawet bez internetu. Ollama opisze zdjęcia i filmy, a Whisper spisze rozmowy. Nie wysyłasz kadrów ani dźwięku do chmury i nie płacisz za analizę przez API.",
      ),
      cloud: t(
        "Prefer a cloud model? Connect your own API key. Your provider’s rates apply.",
        "Wolisz model w chmurze? Podłącz własny klucz API. Wtedy za usługę rozliczasz się z dostawcą.",
      ),
      action: t("Compare AI options", "Porównaj sposoby analizy"),
    },
    chapters: {
      rename: {
        label: t("Rename", "Nazwy"),
        title: t("Camera names in, readable names out.", "Co kryje się pod nazwą VID_4820.mp4?"),
        body: t(
          "Analyze All describes and tags each clip, then renames it with a date and a few words about the scene. To keep the original names, turn on Skip Auto-Rename in Settings first.",
          "Kliknij „Analizuj wszystko”. Każdy film dostanie opis, tagi i nazwę z datą i krótkim opisem sceny. Wolisz zachować nazwy z aparatu? Najpierw włącz w Ustawieniach „Pomiń automatyczną zmianę nazw”.",
        ),
      },
      search: {
        label: t("Search", "Szukaj"),
        title: t("Find the ferry, even when it’s off camera.", "Znajdź prom, nawet gdy nie ma go w kadrze."),
        body: t(
          "Type “ferry” to find a photo, a clip of the boat and a recording where someone mentions it. Try “last ferry” to find just the conversation.",
          "Wpisz „prom”. Znajdziesz zdjęcie i film z promem, ale też nagranie, na którym ktoś o nim mówi. Wpisz „ostatni prom”, żeby znaleźć tę rozmowę.",
        ),
      },
      photos: {
        label: t("Photos + RAW", "Zdjęcia + RAW"),
        title: t("RAW photos next to the footage.", "Zdjęcia RAW obok nagrań."),
        body: t(
          "ARW, DNG and HEIC share one Collection with your clips. For RAW files the catalog reads the embedded preview; the original file is never modified.",
          "ARW, DNG i HEIC trafiają do tej samej Kolekcji co filmy. Z plików RAW katalog czyta wbudowany podgląd, a oryginał zostaje nietknięty.",
        ),
      },
      map: {
        label: t("Offline map", "Mapa offline"),
        title: t("Where did we take that photo?", "Gdzie zrobiliśmy to zdjęcie?"),
        body: t(
          "Camera GPS puts each file on a coarse offline map built into the app. Missing coordinates can be backfilled from a Google Timeline export via the CLI (gps backfill or photos gps backfill); those points appear on the map as approximate and never overwrite camera GPS.",
          "Mapa działa bez internetu. Brakujące współrzędne możesz uzupełnić w CLI z eksportu Osi czasu Google (gps backfill lub photos gps backfill) — w aplikacji pojawiają się na mapie jako przybliżone i nie nadpisują GPS z aparatu.",
        ),
      },
      people: {
        label: t("People", "Osoby"),
        title: t("From the deck to the harbour.", "Rano na pokładzie, wieczorem w porcie."),
        body: t(
          "Your Mac groups faces across videos and photos with ONNX Runtime and Core ML. Answer look-alike pairs with 1, 2 or 3. Backspace undoes a No or a Skip; a merge is final.",
          "Mac grupuje podobne twarze na zdjęciach i filmach. Ty decydujesz, czy połączyć dwie osoby w jedną. Możesz cofnąć „Nie” i „Pomiń”, ale połączenie jest trwałe.",
        ),
      },
      ai: {
        label: t("AI setup", "Wybór AI"),
        title: t("Bring your own AI.", "Ty wybierasz model."),
        body: t(
          "Try different setups on one clip. Each configuration keeps its own analysis variant, so a new model never overwrites the last result.",
          "Wypróbuj kilka konfiguracji na tym samym filmie. Każda zapisuje osobny wariant analizy, więc nowy model nie nadpisze poprzedniego wyniku.",
        ),
      },
      cli: {
        label: "Agent CLI",
        title: t("Put a script on the night shift.", "Zostaw skrypt na noc."),
        body: t(
          "Install the CLI from the app menu. With --json, each event is a single line of NDJSON. Here you can step through the formatted events and check the exit code.",
          "Zainstaluj CLI z menu aplikacji. Z opcją --json każde zdarzenie zajmuje jeden wiersz. Tutaj dla czytelności pokazujemy je z wcięciami. Na końcu skrypt sprawdza kod wyjścia.",
        ),
      },
    },
    seeExample: t("Open the full example", "Przejdź do pełnego przykładu"),
    decisions: [t("Yes", "Tak"), t("No", "Nie"), t("Skip", "Pomiń")],
    outcomes: [
      t("Merged into one person. A merge cannot be undone.", "Scalono w jedną osobę. Scalenia nie da się cofnąć."),
      t("We will remember these are different people.", "Zapamiętamy, że to różne osoby."),
      t("We will ask again in 30 days.", "Zapytamy ponownie za 30 dni."),
    ],
    undo: t("Undo", "Cofnij"),
    replay: t("Replay events", "Odtwórz zdarzenia"),
    options: [
      {
        name: t("Local model", "Lokalny model"),
        title: "Ollama + Whisper",
        body: t(
          "For offline work, start with gemma3:4b on 8 GB or gemma3:12b on 16 GB. Download the models first.",
          "Do pracy offline pobierz najpierw modele. Zacznij od gemma3:4b przy 8 GB RAM lub gemma3:12b przy 16 GB.",
        ),
      },
      {
        name: "API",
        title: "OpenAI / Gemini",
        body: t(
          "Use your own OpenAI-compatible endpoint or Gemini key. For a whole 1–2 TB drive, try Gemini Batch with process-drive --gemini-batch.",
          "Podłącz API zgodne z OpenAI lub klucz Gemini. Na cały dysk 1–2 TB wybierz Gemini Batch: process-drive --gemini-batch.",
        ),
      },
      {
        name: t("Agents", "Agenci"),
        title: "Claude Code / Codex / Cursor Agent",
        body: t(
          "For selected clips, use the vision model available in your signed-in agent CLI. Your plan’s limits apply.",
          "Do wybranych filmów użyj modelu z obsługą obrazu dostępnego w CLI po zalogowaniu. Obowiązują limity Twojego planu.",
        ),
      },
    ],
    compare: {
      title: t("How it compares", "Na tle innych"),
      lead: t(
        "AI Video Cataloger puts videos and RAW photos in one catalog, with face grouping on your Mac, content-based video renaming and an offline map. Analysis runs on AI you already use: a local model, your own API key or a signed-in agent CLI.",
        "Szukasz konkretnej sceny w długim filmie, łączysz biblioteki zdjęć czy porządkujesz dyski przed montażem? Zobacz, która aplikacja najlepiej pasuje do Twojej pracy.",
      ),
      caption: t(
        "AI Video Cataloger compared with Peakto, Invenio and Jumper",
        "AI Video Cataloger w porównaniu z Peakto, Invenio i Jumperem",
      ),
      pick: t("Compare with", "Porównaj z"),
      feature: t("Feature", "Cecha"),
      checked: t("Checked on official pages on", "Sprawdzone na oficjalnych stronach"),
      date: t("15 Dec 2026", "15.12.2026"),
      caveat: t(
        "Plans and prices change, and features vary by plan.",
        "Plany i ceny się zmieniają, a funkcje zależą od planu.",
      ),
      sources: t("Sources", "Źródła"),
      unsigned: t("Not notarized by Apple yet.", "Jeszcze bez notaryzacji Apple."),
      rows: [
        {
          id: "built",
          label: t("Built for", "Do czego służy"),
          cells: {
            avc: {
              head: t("Video and photo archives", "Archiwa filmów i zdjęć"),
              note: t(
                "One catalog across drives, with optional file names from content",
                "Jeden katalog dla wielu dysków; opcjonalnie nazwy plików z treści",
              ),
            },
            peakto: {
              head: t("One view of many libraries", "Wspólny widok wielu bibliotek"),
              note: t(
                "Brings Lightroom, Capture One, Apple Photos and video folders together",
                "Łączy Lightroom, Capture One, Apple Photos i foldery z filmami",
              ),
            },
            invenio: {
              head: t("Scene search on your Mac", "Szukanie scen na Macu"),
              note: t(
                "Searches scenes, on-screen text and dialogue",
                "Szuka scen, tekstu w kadrze i dialogów",
              ),
            },
            jumper: {
              head: t("Footage search for editors", "Szukanie ujęć dla montażystów"),
              note: t(
                "Standalone or inside Premiere Pro, DaVinci Resolve, Final Cut Pro and Avid",
                "Osobno lub w Premiere Pro, DaVinci Resolve, Final Cut Pro i Avidzie",
              ),
            },
          },
        },
        {
          id: "video",
          label: t("Video results", "Wyniki dla filmów"),
          cells: {
            avc: {
              head: t("The right files", "Właściwe pliki"),
              note: t(
                "Found by scene, speech or face; no timecodes inside a clip",
                "Po scenie, słowach lub twarzy; bez znaczników czasu w filmie",
              ),
            },
            peakto: {
              head: t("Moments inside clips", "Momenty w filmach"),
              note: t(
                "Semantic and transcript search, subclips from transcripts",
                "Szukanie po znaczeniu i w transkrypcji, podklipy z transkrypcji",
              ),
            },
            invenio: {
              head: t("Moments inside clips", "Momenty w filmach"),
              note: t(
                "Scene matches with timecodes, plus similar frames",
                "Sceny ze znacznikami czasu i podobne klatki",
              ),
            },
            jumper: {
              head: t("Moments inside clips", "Momenty w filmach"),
              note: t(
                "Visual and speech search in 111 languages, similar shots",
                "Szukanie obrazem i mową w 111 językach, podobne ujęcia",
              ),
            },
          },
        },
        {
          id: "photos",
          label: t("Photos and RAW", "Zdjęcia i RAW"),
          cells: {
            avc: {
              head: t("Photos, including RAW", "Zdjęcia, także RAW"),
              note: t(
                "JPG, PNG, HEIC, ARW and DNG; analysis leaves originals untouched",
                "JPG, PNG, HEIC, ARW i DNG; analiza nie zmienia oryginałów",
              ),
            },
            peakto: {
              head: t("Photos, including RAW", "Zdjęcia, także RAW"),
              note: t(
                "Handles RAW variants and Lightroom or Capture One catalogs",
                "Obsługuje warianty RAW oraz katalogi Lightroom i Capture One",
              ),
            },
            invenio: {
              head: t("Photos", "Zdjęcia"),
              note: t(
                "Similar-photo search; RAW support not confirmed",
                "Szukanie podobnych zdjęć; obsługi RAW nie potwierdziliśmy",
              ),
            },
            jumper: {
              head: t("Video first", "Przede wszystkim wideo"),
              note: t(
                "No photo or RAW catalog in its feature list",
                "Katalogu zdjęć i RAW nie ma na liście funkcji",
              ),
            },
          },
        },
        {
          id: "people",
          label: t("People", "Osoby"),
          cells: {
            avc: {
              head: t("Faces on your Mac", "Twarze na Twoim Macu"),
              note: t(
                "Grouped across videos and photos, with pair review",
                "Grupowane w filmach i zdjęciach, z oceną par",
              ),
            },
            peakto: {
              head: t("Face grouping", "Grupowanie twarzy"),
              note: t("Part of Peakto’s on-device AI", "Część lokalnego AI Peakto"),
            },
            invenio: {
              head: t("Faces across media", "Twarze w zdjęciach i filmach"),
              note: t(
                "The same person in photos and videos; search by @name plus a scene",
                "Ta sama osoba w obu; szukasz przez @imię i opis sceny",
              ),
            },
            jumper: {
              head: t("Speakers; faces in Pro", "Mówcy; twarze w Pro"),
              note: t("People and face search need Jumper Pro", "Szukanie osób i twarzy wymaga Jumper Pro"),
            },
          },
        },
        {
          id: "ai",
          label: t("AI models", "Modele AI"),
          cells: {
            avc: {
              head: t("Your choice", "Twój wybór"),
              note: t(
                "Ollama and Whisper on your Mac, your OpenAI-compatible or Gemini key, or a signed-in agent CLI",
                "Ollama i Whisper na Macu, Twój klucz do API zgodnego z OpenAI lub Gemini albo zalogowane CLI agenta",
              ),
            },
            peakto: {
              head: t("Built in", "Wbudowane"),
              note: t("Peakto’s own models, run locally", "Własne modele Peakto, działające lokalnie"),
            },
            invenio: {
              head: t("Built in", "Wbudowane"),
              note: t(
                "Invenio’s own models, run on device",
                "Własne modele Invenio, działające na urządzeniu",
              ),
            },
            jumper: {
              head: t("Built in, with options", "Wbudowane, z wyborem"),
              note: t(
                "Local models; choose among Jumper’s own options",
                "Lokalne modele; wybór spośród opcji Jumpera",
              ),
            },
          },
        },
        {
          id: "agents",
          label: t("Agent access", "Dostęp dla agentów"),
          cells: {
            avc: {
              head: t("Command-line interface", "Wiersz poleceń (CLI)"),
              note: t(
                "NDJSON events and stable exit codes; no MCP server",
                "Zdarzenia NDJSON i stałe kody wyjścia; bez serwera MCP",
              ),
            },
            peakto: {
              head: t("MCP in Professional", "MCP w planie Professional"),
              note: t(
                "Search, annotations and albums; agent workflows in beta",
                "Wyszukiwanie, adnotacje i albumy; praca z agentami w becie",
              ),
            },
            invenio: {
              head: t("Not listed", "Brak na stronie"),
              note: t("No CLI or MCP on its official pages", "Oficjalne strony nie wymieniają CLI ani MCP"),
            },
            jumper: {
              head: t("MCP and API in Pro", "MCP i API w Pro"),
              note: t(
                "Agentic editing over MCP; not in the €169 version",
                "Montaż z agentem przez MCP; nie w wersji za 169 €",
              ),
            },
          },
        },
        {
          id: "platform",
          label: t("Platform", "Platforma"),
          cells: {
            avc: {
              head: "macOS, Apple Silicon",
              note: t(
                "Direct download. Public source under Elastic License 2.0.",
                "Pobranie ze strony. Kod publiczny na licencji Elastic License 2.0.",
              ),
            },
            peakto: {
              head: "macOS + Peakto Web",
              note: t("Web workspace for teams", "Przestrzeń w przeglądarce dla zespołów"),
            },
            invenio: {
              head: "Mac App Store",
              note: t("macOS 15.6 or later on Apple Silicon", "macOS 15.6 lub nowszy, Apple Silicon"),
            },
            jumper: {
              head: t("macOS and Windows", "macOS i Windows"),
              note: t(
                "Standalone app and editing-app plugins",
                "Osobna aplikacja i wtyczki do programów montażowych",
              ),
            },
          },
        },
        {
          id: "price",
          label: t("Price", "Cena"),
          cells: {
            avc: {
              head: t("Free beta", "Bezpłatna beta"),
              note: t(
                "Remote AI providers may charge you separately",
                "Zewnętrzni dostawcy AI mogą pobierać własne opłaty",
              ),
            },
            peakto: {
              head: t("€270 lifetime", "270 € dożywotnio"),
              note: t(
                "Standard license with one year of major updates; Professional is a separate plan",
                "Licencja Standard z rokiem dużych aktualizacji; Professional to osobny plan",
              ),
            },
            invenio: {
              head: t("Free download; Pro $99.99 lifetime", "Pobranie za darmo; Pro 99,99 $ dożywotnio"),
              note: t(
                "Pro also $6.99 a month or $49.99 a year (US App Store)",
                "Pro także 6,99 $ miesięcznie lub 49,99 $ rocznie (amerykański App Store)",
              ),
            },
            jumper: {
              head: t("€169 one-time", "169 € jednorazowo"),
              note: t(
                "Pro adds faces and MCP: €49 a month, €399 a year or €599 lifetime",
                "Pro z twarzami i MCP: 49 € miesięcznie, 399 € rocznie lub 599 € dożywotnio",
              ),
            },
          },
        },
      ],
    },
    uses: {
      title: t("How can AI Video Cataloger help?", "W czym pomoże ci AI Video Cataloger?"),
      lead: t(
        "Each page shows what you bring, what you get back and the steps in between, with a working example.",
        "Wybierz przykład i przejdź przez niego krok po kroku.",
      ),
    },
    teaser: {
      title: t("Compare us with other apps.", "Porównaj nas z innymi."),
      body: t(
        "We’re not afraid of a little competition. See where each app works best.",
        "Nie boimy się konkurencji. Zobacz, w czym sprawdzi się każda z aplikacji.",
      ),
      all: t("All comparisons", "Wszystkie porównania"),
    },
    questions: "FAQ",
    facts: [
      {
        id: "privacy",
        question: t("What leaves my Mac?", "Co opuszcza mojego Maca?"),
        answer: t(
          "With local Ollama and Whisper, analysis stays on your Mac. Remote providers receive the inputs you route to them. No telemetry. Check for updates manually or opt in to checks at launch.",
          "Z lokalnymi modelami Ollama i Whisper analiza zostaje na Macu. Jeśli wybierzesz usługę zewnętrzną, trafią do niej dane potrzebne do danego etapu. Bez telemetrii. Aktualizacje sprawdzasz ręcznie lub włączasz sprawdzanie przy starcie.",
        ),
      },
      {
        id: "requirements",
        question: t("Which Macs and formats work?", "Jakie Maki i formaty są obsługiwane?"),
        answer: t(
          "This download is for macOS on Apple Silicon (M1 or newer). Videos: MP4, MOV, AVI, MKV and WebM. Photos include JPG, PNG, HEIC and RAW (ARW and DNG).",
          "Wersja dla macOS na Apple Silicon (M1 lub nowszym). Filmy: MP4, MOV, AVI, MKV i WebM. Zdjęcia: m.in. JPG, PNG, HEIC i RAW (ARW oraz DNG).",
        ),
      },
      {
        id: "drives",
        question: t("Can I catalog external drives?", "Czy mogę katalogować dyski zewnętrzne?"),
        answer: t(
          "Search across drives in one Collection. On a read-only mount the app only indexes. Use relocate-root if a path changes. Hide and restore entries in Collection, or explicitly move files to the Trash on writable drives.",
          "Wspólna Kolekcja obejmuje wiele dysków. Na dysku tylko do odczytu aplikacja jedynie indeksuje. Gdy zmieni się ścieżka, użyj relocate-root. W Kolekcji ukryjesz i przywrócisz wpisy, a na zapisywalnym dysku możesz też przenieść pliki do Kosza.",
        ),
      },
      {
        id: "backup",
        question: t("What does Google Drive back up?", "Co trafia na Dysk Google?"),
        answer: t(
          "Opt in to back up the catalog and analysis, not the original media. AES-256-GCM encryption happens before upload. Keys live in macOS Keychain. Keep your own recovery key safe.",
          "Opcjonalna kopia obejmuje katalog i wyniki analizy, nie oryginały. Mac szyfruje je przed wysłaniem (AES-256-GCM). Klucze są w pęku kluczy macOS. Zachowaj swój klucz odzyskiwania.",
        ),
      },
      {
        id: "storage",
        question: t("How does the catalog scale?", "Jak działa duży katalog?"),
        answer: t(
          "With native node:sqlite and WAL, flushing a write was about 300× faster and peak memory fell to about a third in a synthetic 50,000-row catalog benchmark. This measures storage, not AI processing.",
          "W teście na 50 tys. sztucznych wpisów natywny node:sqlite z WAL skrócił czas utrwalenia zapisu około 300 razy, a szczytowe użycie pamięci spadło do około jednej trzeciej. To wynik dla bazy, nie dla analizy AI.",
        ),
      },
      {
        id: "license",
        question: t("Is the beta free?", "Czy beta jest bezpłatna?"),
        answer: t(
          "Yes. The source is public under Elastic License 2.0. Local models need no API key. Remote services may charge separately.",
          "Tak. Kod jest publiczny na licencji Elastic License 2.0. Modele lokalne nie wymagają klucza API. Zewnętrzne usługi mogą być płatne.",
        ),
      },
    ],
    end: t("Start with one folder.", "Zacznij od jednego folderu."),
    feedback: t("Send feedback", "Prześlij opinię"),
  };
}
