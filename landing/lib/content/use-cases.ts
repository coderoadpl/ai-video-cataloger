import type { Locale } from "@/lib/i18n";
import type { RivalId } from "@/lib/rivals";
import type { Frame } from "./catalog";

export const useCaseSlugs = ["rename-clips", "search-speech", "travel-archive", "choose-ai"] as const;
export type UseCaseSlug = (typeof useCaseSlugs)[number];
export type DemoId = "rename" | "sampling" | "search" | "collection" | "map" | "people" | "variants" | "cli";

export type UseCase = {
  slug: UseCaseSlug;
  frame: Frame;
  short: string;
  title: string;
  lede: string;
  inputs: { label: string; detail: string }[];
  outputs: { label: string; detail: string }[];
  demos: { id: DemoId; title: string; body: string }[];
  steps: { title: string; body: string }[];
  notes: string[];
  related: UseCaseSlug[];
  compare: RivalId;
};

export function isUseCaseSlug(value: string): value is UseCaseSlug {
  return useCaseSlugs.some((slug) => slug === value);
}

export function getPageLabels(locale: Locale) {
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  return {
    useCase: t("Use case", "Zastosowanie"),
    indexTitle: t("What people use it for", "Do czego się przydaje"),
    indexLead: t(
      "Try four everyday tasks in your browser, from naming a folder of clips to choosing a model for your library.",
      "Zobacz, jak nazwać filmy z aparatu, znaleźć nagranie po jednym słowie, zebrać zdjęcia z podróży i wybrać model AI. Każdy przykład możesz wypróbować w przeglądarce.",
    ),
    bring: t("You bring", "Od czego zaczynasz"),
    get: t("You get", "Co dostajesz"),
    try: t("Try it", "Wypróbuj"),
    steps: t("How it works", "Jak to działa"),
    notes: t("Good to know", "Warto wiedzieć"),
    related: t("Related", "Zobacz też"),
    compareWith: t("How this compares", "Na tle innych"),
    open: t("Open", "Otwórz"),
    all: t("All use cases", "Wszystkie zastosowania"),
  };
}

export function getUseCases(locale: Locale): UseCase[] {
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  return [
    {
      slug: "rename-clips",
      frame: "coast",
      short: t("Rename a folder of clips", "Zmiana nazw filmów"),
      title: t("Rename a folder of clips by what’s in them", "Nazwij filmy po tym, co widać w kadrze"),
      lede: t(
        "Cameras and phones name files IMG_4021 and DSC_0139. Open the folder once, let the app look at a few frames and listen to the audio, and every clip comes back with a description, tags and a name you can read in Finder.",
        "Aparaty i telefony nazywają pliki IMG_4021 albo DSC_0139. Otwórz folder raz, a aplikacja obejrzy kilka klatek i przesłucha dźwięk. Każdy film dostaje opis, tagi i nazwę, którą przeczytasz w Finderze.",
      ),
      inputs: [
        {
          label: t("A folder or drive of clips", "Folder lub dysk z filmami"),
          detail: t("MP4, MOV, AVI, MKV or WebM, straight from the card", "MP4, MOV, AVI, MKV lub WebM, prosto z karty"),
        },
        {
          label: t("An AI setup", "Wybrany model AI"),
          detail: t(
            "Ollama on this Mac, your own API key or a signed-in agent CLI",
            "Ollama na tym Macu, Twój klucz API albo zalogowane CLI agenta",
          ),
        },
        {
          label: t("Optional: speech", "Opcjonalnie: mowa"),
          detail: t(
            "Local Whisper writes down dialogue; the language is detected automatically",
            "Lokalny Whisper spisuje dialogi, a język wykrywa sam",
          ),
        },
      ],
      outputs: [
        {
          label: t("A readable file name", "Czytelna nazwa pliku"),
          detail: t(
            "The file’s date plus a short slug, such as 2026-07-23_cliffside-village-by-sea.mp4",
            "Data pliku i kilka słów, np. 2026-07-23_cliffside-village-by-sea.mp4",
          ),
        },
        {
          label: t("A description and tags", "Opis i tagi"),
          detail: t("Stored in the catalog on your Mac and used by search", "Zapisane w katalogu na Macu i używane przy szukaniu"),
        },
        {
          label: t("A transcript", "Transkrypcja"),
          detail: t("When transcription is on", "Gdy transkrypcja jest włączona"),
        },
      ],
      demos: [
        {
          id: "rename",
          title: t("Before and after one Analyze All", "Jak zmienią się nazwy filmów?"),
          body: t(
            "Switch between the camera names and the analyzed folder. Pick a clip to see what the catalog stored about it.",
            "Kliknij „Analizuj wszystko”, a potem wybierz film. Zobaczysz nową nazwę, opis i tagi.",
          ),
        },
        {
          id: "sampling",
          title: t("How many frames the model sees", "Ile klatek widzi model"),
          body: t(
            "Fixed mode takes the same number of frames from every clip. Rate mode scales with length. Drag the slider to see where the frames are taken.",
            "Tryb stały bierze tyle samo klatek z każdego filmu. Tryb fps dopasowuje liczbę do długości. Przesuń suwak, żeby zobaczyć, skąd pochodzą klatki.",
          ),
        },
        {
          id: "cli",
          title: t("The same job from a script", "To samo zadanie ze skryptu"),
          body: t(
            "Every run can stream NDJSON events, so a script or an agent can follow progress and read the new name when it’s done.",
            "Każdy przebieg może wysyłać zdarzenia NDJSON, więc skrypt lub agent śledzi postęp i odczytuje nową nazwę na końcu.",
          ),
        },
      ],
      steps: [
        {
          title: t("Open Folder", "Otwórz folder"),
          body: t(
            "Pick the folder in the app header. Clips appear in the sidebar under their camera names.",
            "Wybierz folder w nagłówku aplikacji. Filmy pojawią się na pasku bocznym pod nazwami z aparatu.",
          ),
        },
        {
          title: t("Choose how frames are sampled", "Wybierz sposób pobierania klatek"),
          body: t(
            "Fixed mode takes 3 frames per clip by default (1 to 10). Rate mode takes one frame every 30 seconds, from 3 to 24 per clip.",
            "Domyślnie aplikacja pobiera 3 klatki z filmu. Możesz wybrać stałą liczbę od 1 do 10 albo uzależnić ją od długości nagrania: jedna klatka na 30 sekund, od 3 do 24 na film.",
          ),
        },
        {
          title: t("Decide whether to rename files", "Zdecyduj, czy zmienić nazwy plików"),
          body: t(
            "By default, analysis renames the original files. To keep their names, enable Skip Auto-Rename in Settings before you start. You still get descriptions, tags and transcripts.",
            "Podczas analizy aplikacja domyślnie zmienia nazwy oryginalnych plików. Jeśli chcesz je zachować, najpierw włącz w Ustawieniach „Pomiń automatyczną zmianę nazw”. Nadal dostaniesz opisy, tagi i transkrypcje.",
          ),
        },
        {
          title: t("Analyze All", "Analizuj wszystko"),
          body: t(
            "The model describes the frames and Whisper transcribes the audio. The catalog saves a separate analysis for each configuration.",
            "Model opisuje klatki, a Whisper zapisuje wypowiedzi. Wyniki dla każdej konfiguracji znajdziesz w katalogu jako osobny wariant analizy.",
          ),
        },
      ],
      notes: [
        t(
          "On a read-only drive the app only indexes; nothing is renamed.",
          "Na dysku tylko do odczytu aplikacja jedynie indeksuje i niczego nie zmienia.",
        ),
        t(
          "If two clips end up with the same name, the second one gets a unique name instead of replacing the first.",
          "Gdy dwa filmy dostaną tę samą nazwę, drugi otrzyma unikalną nazwę zamiast zastąpić pierwszy.",
        ),
        t(
          "For a whole 1–2 TB drive, process-drive --gemini-batch sends the work as Gemini Batch jobs.",
          "Na cały dysk 1–2 TB użyj process-drive --gemini-batch, które wysyła pracę jako zadania Gemini Batch.",
        ),
      ],
      related: ["search-speech", "choose-ai"],
      compare: "jumper",
    },
    {
      slug: "search-speech",
      frame: "ferry",
      short: t("Find a clip by what was said", "Szukaj po słowach"),
      title: t("Find the clip where someone said it", "Znajdź film, w którym ktoś to powiedział"),
      lede: t(
        "You remember the line, not the file. With transcription on, the spoken words join descriptions, tags and file names in one search index on your Mac, and the answer is the file you were looking for.",
        "Pamiętasz zdanie, a nie nazwę pliku. Z włączoną transkrypcją wypowiedziane słowa trafiają do jednego indeksu z opisami, tagami i nazwami plików na Twoim Macu. Wynikiem jest plik, którego szukasz.",
      ),
      inputs: [
        {
          label: t("Clips with speech", "Filmy z mową"),
          detail: t("Interviews, vlogs, voice notes, chatter on the road", "Wywiady, vlogi, notatki głosowe, rozmowy w drodze"),
        },
        {
          label: t("Whisper on this Mac", "Whisper na tym Macu"),
          detail: t("Local transcription; pick the model size in Settings", "Transkrypcja lokalna; wielkość modelu wybierasz w Ustawieniach"),
        },
        {
          label: t("A few words you remember", "Kilka zapamiętanych słów"),
          detail: t("Each word also matches as the start of a longer one", "Każde słowo pasuje też jako początek dłuższego"),
        },
      ],
      outputs: [
        {
          label: t("A ranked list of files", "Lista plików według trafności"),
          detail: t("Videos and photos in one list", "Filmy i zdjęcia na jednej liście"),
        },
        {
          label: t("Filters for scripts", "Filtry dla skryptów"),
          detail: t(
            "The CLI narrows results with --tag, --person, --from, --to and --has-gps",
            "CLI zawęża wyniki przez --tag, --person, --from, --to i --has-gps",
          ),
        },
        {
          label: t("Files, not timecodes", "Pliki, nie znaczniki czasu"),
          detail: t("Open the file and scrub to the moment yourself", "Otwierasz plik i sam przewijasz do momentu"),
        },
      ],
      demos: [
        {
          id: "search",
          title: t("Search a sample catalog", "Przeszukaj przykładowy katalog"),
          body: t(
            "Search for “ferry” to see a photo and two clips. Now try “last ferry”. Only the recording from the deck has both words in the transcript.",
            "Wpisz „prom”. Zobaczysz zdjęcie i dwa filmy. Dopisz „ostatni”. Tylko w nagraniu z pokładu padają oba słowa.",
          ),
        },
      ],
      steps: [
        {
          title: t("Turn on transcription", "Włącz transkrypcję"),
          body: t(
            "Choose local Whisper in Settings or in the Setup Wizard. The spoken language is detected automatically.",
            "Wybierz lokalny Whisper w Ustawieniach albo w kreatorze konfiguracji. Język mowy zostanie wykryty automatycznie.",
          ),
        },
        {
          title: t("Analyze the folder", "Przeanalizuj folder"),
          body: t(
            "Descriptions, tags and transcripts are written to the catalog on your Mac.",
            "Opisy, tagi i transkrypcje trafiają do katalogu na Twoim Macu.",
          ),
        },
        {
          title: t("Type what you remember", "Wpisz, co pamiętasz"),
          body: t(
            "Every word you type has to match somewhere in the file’s entry. Photos and videos come back together.",
            "Każde wpisane słowo musi gdzieś pasować do wpisu pliku. Zdjęcia i filmy wracają razem.",
          ),
        },
        {
          title: t("Script it", "Zautomatyzuj"),
          body: t(
            "ai-video-cataloger search ferry --json returns the results to a script or an agent.",
            "ai-video-cataloger search prom --json zwraca wyniki skryptowi lub agentowi.",
          ),
        },
      ],
      notes: [
        t(
          "Ranking favours names over speech. In the current version a match in the original file name weighs 80, the new name 70, place 55, tags 45, description 30 and transcript 5.",
          "Ranking przedkłada nazwy nad mowę. W obecnej wersji trafienie w oryginalnej nazwie pliku waży 80, w nowej nazwie 70, w miejscu 55, w tagach 45, w opisie 30, a w transkrypcji 5.",
        ),
        t(
          "Results are whole files. The app doesn’t show timecodes inside a clip.",
          "Wyniki to całe pliki. Aplikacja nie pokazuje znaczników czasu wewnątrz filmu.",
        ),
        t(
          "Transcription runs on your Mac when you choose local Whisper.",
          "Z lokalnym Whisperem transkrypcja odbywa się na Twoim Macu.",
        ),
      ],
      related: ["rename-clips", "travel-archive"],
      compare: "invenio",
    },
    {
      slug: "travel-archive",
      frame: "lake",
      short: t("People and places", "Osoby i miejsca"),
      title: t("Keep a whole trip in one library", "Cała podróż w jednej bibliotece"),
      lede: t(
        "A trip leaves RAW files from the camera, HEIC from the phone and clips from both, spread over cards and drives. Collection puts them in one place, with the people and places attached.",
        "Po podróży zostają pliki RAW z aparatu, HEIC z telefonu i filmy z obu, rozrzucone po kartach i dyskach. Kolekcja zbiera je w jednym miejscu, razem z osobami i miejscami.",
      ),
      inputs: [
        {
          label: t("Camera and phone photos", "Zdjęcia z aparatu i telefonu"),
          detail: t("ARW, DNG, HEIC, JPG and PNG", "ARW, DNG, HEIC, JPG i PNG"),
        },
        {
          label: t("Clips from any camera", "Filmy z dowolnej kamery"),
          detail: t("On this Mac or on external drives", "Na tym Macu lub na dyskach zewnętrznych"),
        },
        {
          label: t("Optional: a Google Timeline export (CLI)", "Opcjonalnie: eksport z Osi czasu Google (przez CLI)"),
          detail: t("Backfills locations via gps backfill / photos gps backfill", "Uzupełnia miejsca poleceniem gps backfill / photos gps backfill"),
        },
      ],
      outputs: [
        {
          label: t("One Collection", "Jedna Kolekcja"),
          detail: t("Videos and photos across drives, sortable by capture date", "Filmy i zdjęcia z wielu dysków, z sortowaniem po dacie wykonania"),
        },
        {
          label: t("An offline map", "Mapa offline"),
          detail: t("Pins from camera GPS, plus approximate Timeline points", "Pinezki z GPS aparatu i przybliżone punkty z Osi czasu"),
        },
        {
          label: t("People", "Osoby"),
          detail: t("Faces grouped across photos and videos on your Mac", "Twarze grupowane w zdjęciach i filmach na Twoim Macu"),
        },
      ],
      demos: [
        {
          id: "collection",
          title: t("One Collection for photos and clips", "Jedna Kolekcja dla zdjęć i filmów"),
          body: t(
            "Filter the collection by media type. The newest files appear first. Hide a file and bring it back: hiding is reversible and never touches the original.",
            "Wybierz filmy lub zdjęcia. Najnowsze zobaczysz na początku. Spróbuj ukryć plik i przywrócić go. Oryginał pozostanie na dysku.",
          ),
        },
        {
          id: "map",
          title: t("Camera GPS first, Timeline second", "Najpierw GPS aparatu, potem Oś czasu"),
          body: t(
            "Pick a pin or a cluster. Then toggle the preview to see how two clips backfilled from Google Timeline via the CLI appear on the map as approximate points.",
            "Wybierz pinezkę lub grupę. Przełącz podgląd, żeby zobaczyć, jak dwa filmy uzupełnione w CLI z Osi czasu Google pojawiają się na mapie jako punkty przybliżone.",
          ),
        },
        {
          id: "people",
          title: t("Review look-alikes from photos and video", "Oceń podobne osoby ze zdjęć i filmów"),
          body: t(
            "Each pair shows where the faces came from. Answer with the buttons or with the 1, 2 and 3 keys.",
            "Każda para pokazuje, skąd pochodzą twarze. Odpowiadaj przyciskami albo klawiszami 1, 2 i 3.",
          ),
        },
      ],
      steps: [
        {
          title: t("Add the trip folders", "Dodaj foldery z podróży"),
          body: t(
            "Open each folder or drive once. Collection then searches across all of them.",
            "Otwórz raz każdy folder lub dysk. Kolekcja przeszukuje potem wszystkie naraz.",
          ),
        },
        {
          title: t("Analyze photos and videos", "Przeanalizuj zdjęcia i filmy"),
          body: t(
            "For ARW and DNG the app reads the embedded JPEG preview. Originals are never modified.",
            "Z plików ARW i DNG aplikacja czyta wbudowany podgląd JPEG. Oryginały nie są zmieniane.",
          ),
        },
        {
          title: t("Fill location gaps (CLI)", "Uzupełnij brakujące miejsca (CLI)"),
          body: t(
            "Run gps backfill (videos) or photos gps backfill (photos) in the CLI with your Google Timeline export. Camera GPS always wins, and the app displays backfilled points as approximate.",
            "Uruchom w CLI gps backfill (filmy) lub photos gps backfill (zdjęcia), podając plik z Osi czasu Google. GPS z aparatu ma pierwszeństwo, a aplikacja pokazuje uzupełnione punkty jako przybliżone.",
          ),
        },
        {
          title: t("Review people", "Przejrzyj osoby"),
          body: t(
            "Turn on faces, then answer “Is this the same person?” with 1 (yes), 2 (no) or 3 (skip).",
            "Włącz twarze i odpowiadaj na „Czy to ta sama osoba?” klawiszem 1 (tak), 2 (nie) lub 3 (pomiń).",
          ),
        },
      ],
      notes: [
        t(
          "The map is a coarse world outline (Natural Earth 1:110m) built into the app: country shapes, no streets, no tiles, no network requests.",
          "Mapa to uproszczony zarys świata (Natural Earth 1:110m) wbudowany w aplikację: kształty krajów, bez ulic, bez kafelków i bez połączeń z siecią.",
        ),
        t(
          "Looking up place names needs a place dataset that isn’t published yet, so this beta shows pins, not town names.",
          "Rozpoznawanie nazw miejsc wymaga bazy, która nie została jeszcze opublikowana, więc ta beta pokazuje pinezki, a nie nazwy miejscowości.",
        ),
        t(
          "A person appears after at least two sightings, so a single photo never creates one.",
          "Osoba pojawia się po co najmniej dwóch wystąpieniach, więc jedno zdjęcie jej nie utworzy.",
        ),
        t(
          "Turning faces off pauses indexing and hides People; your answers are kept.",
          "Wyłączenie twarzy wstrzymuje indeksowanie i ukrywa Osoby, ale Twoje odpowiedzi zostają.",
        ),
      ],
      related: ["search-speech", "rename-clips"],
      compare: "peakto",
    },
    {
      slug: "choose-ai",
      frame: "stars",
      short: t("Local and cloud models", "Modele lokalne i chmurowe"),
      title: t("Choose the AI for each job", "Dobierz AI do zadania"),
      lede: t(
        "A private family archive, a 2 TB drive of b-roll and five clips for tomorrow’s edit need different models. The app works with what you already have and keeps each setup’s results apart.",
        "Prywatne archiwum rodzinne, dysk 2 TB z przebitkami i pięć filmów na jutrzejszy montaż potrzebują różnych modeli. Aplikacja korzysta z tego, co już masz, i trzyma wyniki każdej konfiguracji osobno.",
      ),
      inputs: [
        {
          label: t("On this Mac", "Na tym Macu"),
          detail: t("Ollama for vision, Whisper for speech", "Ollama do obrazu, Whisper do mowy"),
        },
        {
          label: "API",
          detail: t("An OpenAI-compatible endpoint or a Gemini key", "API zgodne z OpenAI albo klucz Gemini"),
        },
        {
          label: t("Agents", "Agenci"),
          detail: t("Claude Code, Codex or Cursor Agent, signed in", "Zalogowany Claude Code, Codex lub Cursor Agent"),
        },
      ],
      outputs: [
        {
          label: t("A variant per setup", "Wariant dla każdej konfiguracji"),
          detail: t("Switch between results on any clip and select the one to keep", "Przełączasz wyniki na dowolnym filmie i wybierasz ten, który zostaje"),
        },
        {
          label: t("Script-friendly output", "Wynik dla skryptów"),
          detail: t("NDJSON events and stable exit codes", "Zdarzenia NDJSON i stałe kody wyjścia"),
        },
      ],
      demos: [
        {
          id: "variants",
          title: t("One clip, three setups", "Jeden film, trzy konfiguracje"),
          body: t(
            "Each setup leaves its own analysis variant. Pick the setup to read its trade-offs, then select which variant the catalog uses.",
            "Każda konfiguracja zostawia własny wariant analizy. Wybierz konfigurację, żeby poznać jej plusy i minusy, a potem zdecyduj, którego wariantu używa katalog.",
          ),
        },
        {
          id: "cli",
          title: t("Hand the night shift to a script", "Zostaw analizę na noc"),
          body: t(
            "The same analysis from the command line, with events a script or an agent can parse.",
            "Ta sama analiza z wiersza poleceń, ze zdarzeniami, które odczyta skrypt lub agent.",
          ),
        },
      ],
      steps: [
        {
          title: t("Run the Setup Wizard", "Uruchom kreator konfiguracji"),
          body: t(
            "It walks through the AI choice and helps you download local models before the first analysis.",
            "Przeprowadzi Cię przez wybór AI i pomoże pobrać modele lokalne przed pierwszą analizą.",
          ),
        },
        {
          title: t("Start small", "Zacznij od mniejszego modelu"),
          body: t(
            "gemma3:4b suits 8 GB of memory, gemma3:12b suits 16 GB.",
            "gemma3:4b pasuje do 8 GB pamięci, gemma3:12b do 16 GB.",
          ),
        },
        {
          title: t("Compare variants", "Porównaj warianty"),
          body: t(
            "Analyze a clip again with another setup. Both results stay, each under its own configuration.",
            "Przeanalizuj film ponownie inną konfiguracją. Oba wyniki zostają, każdy przy swojej konfiguracji.",
          ),
        },
        {
          title: t("Scale out", "Skaluj"),
          body: t(
            "For a whole drive, run process-drive; add --gemini-batch to send it to Gemini Batch.",
            "Na cały dysk uruchom process-drive; dodaj --gemini-batch, żeby wysłać pracę do Gemini Batch.",
          ),
        },
      ],
      notes: [
        t(
          "With Ollama and Whisper, analysis stays on your Mac. Remote providers receive the inputs you route to them.",
          "Z Ollamą i Whisperem analiza zostaje na Macu. Zewnętrzni dostawcy dostają dane, które im przekażesz.",
        ),
        t(
          "Agent CLIs use the vision model of your signed-in plan, and that plan’s limits apply.",
          "CLI agentów używa modelu z obsługą obrazu z Twojego planu i obowiązują limity tego planu.",
        ),
        t(
          "Changing the app’s language doesn’t rewrite variants you already have.",
          "Zmiana języka aplikacji nie przepisuje istniejących wariantów.",
        ),
        t("No telemetry. Update checks are manual unless you opt in.", "Bez telemetrii. Aktualizacje sprawdzasz ręcznie, chyba że włączysz automatyczne."),
      ],
      related: ["rename-clips", "search-speech"],
      compare: "peakto",
    },
  ];
}

export function getUseCase(locale: Locale, slug: UseCaseSlug): UseCase {
  const found = getUseCases(locale).find((entry) => entry.slug === slug);
  if (!found) throw new Error(`Unknown use case ${slug}`);
  return found;
}
