import type { Locale } from "@/lib/i18n";
import type { RivalId } from "@/lib/rivals";
import type { Frame } from "./catalog";
import type { UseCaseSlug } from "./use-cases";

export type Article = {
  id: RivalId;
  frame: Frame;
  title: string;
  question: string;
  quick: string;
  example: { title: string; body: string[] };
  pickRival: string[];
  pickAvc: string[];
  tradeoffs: string[];
  useCase: UseCaseSlug;
};

export function getCompareLabels(locale: Locale) {
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  return {
    eyebrow: t("Comparison", "Porównanie"),
    hubTitle: t("How AI Video Cataloger compares", "AI Video Cataloger na tle innych"),
    quick: t("Quick answer", "W skrócie"),
    read: t("Read the comparison", "Czytaj porównanie"),
    example: t("An example", "Przykład"),
    pick: (name: string) => t(`Pick ${name} if`, `Wybierz ${name}, jeśli`),
    differ: t("Where they differ", "Czym się różnią"),
    tradeoffs: t("What AI Video Cataloger doesn’t do", "Czego AI Video Cataloger nie robi"),
    others: t("Other comparisons", "Inne porównania"),
    seeUseCase: t("See it in practice", "Zobacz w praktyce"),
    matrixTitle: t("All facts side by side", "Wszystkie fakty obok siebie"),
    figure: t(
      "Diagram based on each product’s documented features. Not a screenshot.",
      "Schemat na podstawie funkcji opisanych przez producentów. To nie zrzut ekranu.",
    ),
  };
}

export function getArticles(locale: Locale): Article[] {
  const t = (en: string, pl: string) => (locale === "pl" ? pl : en);
  return [
    {
      id: "peakto",
      frame: "lake",
      title: t("AI Video Cataloger vs Peakto", "AI Video Cataloger czy Peakto?"),
      question: t(
        "Plain folders and drives, or one view over the photo libraries you already keep?",
        "Zwykłe foldery i dyski czy wspólny widok bibliotek zdjęć, które już prowadzisz?",
      ),
      quick: t(
        "Pick Peakto if your photos already live in Lightroom, Capture One or Apple Photos and you want one view over all of them, with moments inside clips and a web workspace for a team. Pick AI Video Cataloger if your media sits in folders and on drives, you want the clips themselves renamed by content, and you want to choose the model that does the analysis.",
        "Peakto łączy biblioteki Lightrooma, Capture One i Apple Photos we wspólnym widoku. Wybierz AI Video Cataloger, jeśli trzymasz filmy i zdjęcia w zwykłych folderach i chcesz, żeby już w Finderze było widać po nazwie, co jest na nagraniu.",
      ),
      example: {
        title: t("Ten years of catalogs and one drive of trip footage", "Dziesięć lat katalogów i jeden dysk z nagraniami z podróży"),
        body: [
          t(
            "Peakto sits on top of the libraries you already keep. It brings Lightroom and Capture One catalogs, Apple Photos and video folders into one view, and handles RAW variants inside them.",
            "W Peakto możesz przeszukać naraz stare katalogi Lightrooma i Capture One, bibliotekę Apple Photos i nowy dysk z filmami. Zobaczysz też różne wersje tego samego zdjęcia RAW.",
          ),
          t(
            "AI Video Cataloger doesn’t read those catalogs. It works on the files in folders and on drives, keeps its own catalog on your Mac, and can rename the clips so they make sense in Finder and in any editor.",
            "AI Video Cataloger nie czyta tych katalogów. Pracuje na plikach w folderach i na dyskach, prowadzi własny katalog na Twoim Macu i może zmienić nazwy filmów, żeby były czytelne w Finderze i w każdym programie do montażu.",
          ),
        ],
      },
      pickRival: [
        t("Your photos already live in Lightroom, Capture One or Apple Photos.", "Zdjęcia masz już w Lightroomie, Capture One lub Apple Photos."),
        t("You want moments inside clips and subclips cut from transcripts.", "Chcesz wyszukiwać sceny i wycinać fragmenty filmu na podstawie transkrypcji."),
        t("A team needs a shared workspace in the browser.", "Zespół potrzebuje wspólnej przestrzeni w przeglądarce."),
        t("You want MCP access for agents, in the Professional plan.", "Chcesz dostępu przez MCP dla agentów, w planie Professional."),
      ],
      pickAvc: [
        t("Your media sits in plain folders and on external drives.", "Pliki leżą w zwykłych folderach i na dyskach zewnętrznych."),
        t("You want the video files themselves renamed by what’s in them.", "Chcesz rozpoznać treść nagrania po nazwie pliku."),
        t(
          "You want to choose the model: local, your own API key or a signed-in agent CLI.",
          "Chcesz wybrać model: lokalny, przez własny klucz API albo w zalogowanym CLI agenta.",
        ),
        t("You’d like to start with a free beta whose source is public.", "Chcesz zacząć od bezpłatnej bety z publicznym kodem."),
      ],
      tradeoffs: [
        t("It finds files, not moments: there are no timecodes inside a clip.", "Znajduje pliki, nie momenty: nie ma znaczników czasu w filmie."),
        t("It doesn’t read Lightroom, Capture One or Apple Photos libraries.", "Nie czyta bibliotek Lightroom, Capture One ani Apple Photos."),
        t("It runs on macOS with Apple Silicon only, with no web workspace.", "Działa tylko na macOS z Apple Silicon, bez wersji w przeglądarce."),
        t("Agents use the command line; there’s no MCP server.", "Agenci korzystają z wiersza poleceń; nie ma serwera MCP."),
      ],
      useCase: "travel-archive",
    },
    {
      id: "invenio",
      frame: "city",
      title: t("AI Video Cataloger vs Invenio", "AI Video Cataloger czy Invenio?"),
      question: t("Find the file, or find the moment?", "Znaleźć plik czy moment w filmie?"),
      quick: t(
        "Pick Invenio if you want to describe a scene and land on the exact moment inside a long clip, including text that appears on screen, and you like installing from the Mac App Store. Pick AI Video Cataloger if RAW photos belong in the same catalog, if you want readable file names, or if scripts and agents need a command line.",
        "Invenio wskaże, w którym miejscu filmu pojawia się szukana scena lub napis. AI Video Cataloger znajdzie cały plik. Wybierz go, jeśli chcesz też uporządkować zdjęcia RAW i nadać filmom czytelne nazwy.",
      ),
      example: {
        title: t("Somebody mentioned the ferry", "Ktoś wspomniał o promie"),
        body: [
          t(
            "You have a week of footage and remember just one word: “ferry”. In the sample catalog, that word turns up in the transcripts of two clips. Open either file and scrub to the line.",
            "Masz nagrania z całego tygodnia i pamiętasz tylko, że ktoś mówił o promie. Wpisujesz „prom”. W wynikach są dwa nagrania i zdjęcie promu. Otwierasz film i przewijasz do szukanej wypowiedzi.",
          ),
          t(
            "Invenio is built for the next step: its scene matches come with timecodes, so the result is the moment itself, and it can also find similar frames.",
            "Invenio pokazuje w wynikach znaczniki czasu. Możesz od razu przejść do znalezionej sceny albo poszukać podobnych kadrów.",
          ),
        ],
      },
      pickRival: [
        t("You want results as moments inside clips, with timecodes.", "Chcesz przejść z wyników prosto do wybranej sceny."),
        t("You search for text that appears on screen.", "Szukasz tekstu widocznego w kadrze."),
        t("You want to find similar frames or photos.", "Chcesz znajdować podobne klatki lub zdjęcia."),
        t("You prefer a Mac App Store install with a free download.", "Wolisz instalację z Mac App Store i darmowe pobranie."),
      ],
      pickAvc: [
        t("Your library includes RAW photos (ARW, DNG).", "W bibliotece są zdjęcia RAW (ARW, DNG)."),
        t("You want clips renamed by content.", "Chcesz, żeby nazwy plików opisywały nagrania."),
        t("Scripts or agents need a CLI with NDJSON events.", "Skrypty lub agenci potrzebują CLI ze zdarzeniami NDJSON."),
        t("You want to pick the AI model yourself.", "Chcesz sam wybrać model AI."),
      ],
      tradeoffs: [
        t("No timecodes inside a clip: results are whole files.", "Nie ma znaczników czasu w filmie: wynikiem są całe pliki."),
        t("No dedicated search for text on screen.", "Nie ma osobnego szukania tekstu w kadrze."),
        t("It’s a direct download, not a Mac App Store app.", "Pobierasz ją ze strony, nie z Mac App Store."),
      ],
      useCase: "search-speech",
    },
    {
      id: "jumper",
      frame: "canyon",
      title: t("AI Video Cataloger vs Jumper", "AI Video Cataloger czy Jumper?"),
      question: t("Before the edit, or inside it?", "Przed montażem czy w trakcie?"),
      quick: t(
        "Pick Jumper if you search footage while you edit, inside Premiere Pro, DaVinci Resolve, Final Cut Pro or Avid, or if you also work on Windows. Pick AI Video Cataloger for the work before the edit: naming and cataloging clips and photos across drives, with the AI model of your choice.",
        "Jumper pomaga znaleźć ujęcie w trakcie montażu, bez wychodzenia z Premiere Pro, DaVinci Resolve, Final Cut Pro czy Avida. AI Video Cataloger przydaje się wcześniej: opisuje i nazywa filmy z wielu dysków, zanim trafią do montażu.",
      ),
      example: {
        title: t("Four cards after a shoot", "Cztery karty po zdjęciach"),
        body: [
          t(
            "You copy four cards to a drive. AI Video Cataloger describes every clip, renames it by what’s on screen and adds the photos to the same Collection, so the files already make sense when you open your editor.",
            "Kopiujesz cztery karty na dysk. AI Video Cataloger opisuje każdy film, nadaje mu nazwę od tego, co widać w kadrze, i dodaje zdjęcia do tej samej Kolekcji. Gdy otworzysz program do montażu, pliki są już uporządkowane.",
          ),
          t(
            "Jumper works where the cut happens. Inside the editing app it finds moments by image or by speech in 111 languages and suggests similar shots.",
            "W Jumperze szukasz po obrazie lub wypowiedzi już podczas montażu. Możesz też wybrać kadr i poprosić o podobne ujęcia.",
          ),
        ],
      },
      pickRival: [
        t("You want search inside your editing app.", "Chcesz szukać w swoim programie do montażu."),
        t("You need speech search in many languages; Jumper lists 111.", "Pracujesz z nagraniami w wielu językach. Jumper deklaruje obsługę 111 języków."),
        t("You work on Windows as well as macOS.", "Pracujesz na Windowsie i macOS."),
        t("You want agentic editing over MCP, in Jumper Pro.", "Chcesz zlecać montaż agentowi przez MCP w Jumper Pro."),
      ],
      pickAvc: [
        t(
          "You want clips renamed and described before they reach any editor.",
          "Chcesz, żeby filmy miały nazwy i opisy, zanim trafią do montażu.",
        ),
        t("You also keep photos and RAW files.", "Masz też zdjęcia i pliki RAW."),
        t("You want face grouping in the free beta, not a Pro tier.", "Chcesz grupowania twarzy w bezpłatnej becie, a nie w planie Pro."),
        t("You want to bring your own model.", "Chcesz używać własnego modelu."),
      ],
      tradeoffs: [
        t(
          "No editing-app plugin: you work in the app or the CLI, then hand files to your editor.",
          "Nie ma wtyczki do programów montażowych: pracujesz w aplikacji lub w CLI i przekazujesz pliki dalej.",
        ),
        t("Results are files, not moments on a timeline.", "Wynikiem są pliki, a nie momenty na osi czasu."),
        t("It runs on macOS with Apple Silicon only.", "Działa tylko na macOS z Apple Silicon."),
      ],
      useCase: "rename-clips",
    },
  ];
}

export function getArticle(locale: Locale, id: RivalId): Article {
  const found = getArticles(locale).find((entry) => entry.id === id);
  if (!found) throw new Error(`Unknown comparison ${id}`);
  return found;
}
