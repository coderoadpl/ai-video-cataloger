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
    tour: t("Walkthrough", "Jak to działa"),
    privacy: t("Privacy", "Prywatność"),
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
    inside: t("Inside the catalog", "Zajrzyj do katalogu"),
    demo: t("Interactive example", "Interaktywny przykład"),
    chapters: {
      photos: {
        label: t("Photos + RAW", "Zdjęcia + RAW"),
        title: t("Find the lake. Keep the RAW.", "Znajdź jezioro. Zachowaj RAW."),
        body: t(
          "Pick a frame to see its tags. Descriptions and previews live in the catalog. Analysis never writes to the original photo.",
          "Wybierz zdjęcie, żeby zobaczyć jego tagi. Opisy i podglądy trafiają do katalogu. Analiza nie zmienia oryginału.",
        ),
      },
      people: {
        label: t("People", "Osoby"),
        title: t("Same person?", "Ta sama osoba?"),
        body: t(
          "Your Mac groups faces across video and photos using ONNX Runtime and Core ML. Review a match with 1, 2 or 3. Backspace undoes your choice.",
          "Mac grupuje twarze z filmów i zdjęć dzięki ONNX Runtime i Core ML. Oceń parę klawiszem 1, 2 lub 3. Backspace cofa decyzję.",
        ),
      },
      map: {
        label: t("Offline map", "Mapa offline"),
        title: t("Follow the coastline.", "Wzdłuż wybrzeża."),
        body: t(
          "Pick a pin. Camera GPS places each shot on the map. Fill gaps from a Google Timeline export. The map ships with the app and makes zero network requests.",
          "Wybierz pinezkę. Mapa korzysta z GPS aparatu, a luki uzupełnisz eksportem z Osi czasu Google. Jest częścią aplikacji i nie łączy się z siecią.",
        ),
      },
      video: {
        label: t("Video", "Filmy"),
        title: t("A name for every scene.", "Nazwa, która opisuje scenę."),
        body: t(
          "Sample a fixed number of frames or scale with duration. Rate mode defaults to one frame per 30 seconds, with 3 to 24 frames per clip. Add local Whisper transcripts and optionally rename the file.",
          "Wybierz stałą liczbę klatek lub dostosuj ją do długości filmu. W trybie fps aplikacja domyślnie pobiera jedną klatkę co 30 sekund, od 3 do 24 na film. Lokalny Whisper spisze dialogi. Zmiana nazwy jest opcjonalna.",
        ),
      },
      cli: {
        label: "Agent CLI",
        title: t("Put a script on the night shift.", "Zostaw skrypt na noc."),
        body: t(
          "Install the CLI from the app menu. Add --json for an NDJSON event stream and use stable exit codes in scripts and agents. Replay a sample run here.",
          "Zainstaluj CLI z menu aplikacji. Flaga --json włącza strumień zdarzeń NDJSON. Skrypty i agenci mogą polegać na stałych kodach wyjścia. Tu odtworzysz przykładowy przebieg.",
        ),
      },
      ai: {
        label: t("AI setup", "Wybór AI"),
        title: t("Bring your own AI.", "Ty wybierasz model."),
        body: t(
          "Try different setups on one clip. Each configuration keeps its own analysis, so you can compare results without overwriting a take.",
          "Wypróbuj kilka konfiguracji na tym samym filmie. Każda zapisuje osobny wariant analizy. Porównasz je bez nadpisywania wyników.",
        ),
      },
    },
    tags: [
      t("lake · mountains · cabin", "jezioro · góry · chata"),
      t("village · cliffs · sea", "miasteczko · klify · morze"),
      t("river · forest · clouds", "rzeka · las · chmury"),
    ],
    decisions: [t("Yes", "Tak"), t("No", "Nie"), t("Skip", "Pomiń")],
    outcomes: [
      t("Match confirmed", "Ta sama osoba"),
      t("Kept separate", "Dwie różne osoby"),
      t("Pair skipped", "Pominięto parę"),
    ],
    undo: t("Undo", "Cofnij"),
    replay: t("Replay events", "Odtwórz zdarzenia"),
    options: [
      {
        name: t("On this Mac", "Na tym Macu"),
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
    questions: t("Before you download", "Zanim pobierzesz"),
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
