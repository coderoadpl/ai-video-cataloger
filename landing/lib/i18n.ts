export type Locale = "en" | "pl";

export type Dictionary = {
  locale: Locale;
  metadata: {
    title: string;
    description: string;
  };
  siteBanner: {
    text: string;
  };
  header: {
    nav: {
      howItWorks: string;
      features: string;
      privacy: string;
      faq: string;
      blog: string;
    };
    languageLabel: string;
    download: string;
    themeToggle: {
      light: string;
      dark: string;
    };
  };
  hero: {
    badge: string;
    title: string;
    description: string;
    primaryButton: string;
    subNote: string;
    gatekeeperPrefix: string;
    gatekeeperLink: string;
    gatekeeperSuffix: string;
    imageAlt: string;
  };
  beforeAfter: {
    heading: string;
    subline: string;
    renames: Array<{
      oldName: string;
      newName: string;
    }>;
  };
  howItWorks: {
    heading: string;
    steps: Array<{
      title: string;
      description: string;
    }>;
  };
  features: {
    heading: string;
    subheading: string;
    items: Array<{
      title: string;
      description: string;
    }>;
  };
  privacy: {
    heading: string;
    intro: string;
    cards: Array<{
      title: string;
      description: string;
    }>;
  };
  cli: {
    heading: string;
    subline: string;
    lines: string[];
  };
  requirements: {
    heading: string;
    cloudCallout: {
      title: string;
      body: string;
    };
    baseline: string;
    tiers: Array<{
      size: string;
      badge: string;
      description: string;
    }>;
    warning: string;
    memoryNote: string;
    diskHeading: string;
    diskItems: Array<{
      label: string;
      size: string;
      sizeMb: number;
    }>;
    closing: string;
  };
  recommendations: {
    heading: string;
    disclaimer: string;
    scenarios: Array<{
      heading: string;
      rows: Array<{
        label: string;
        description: string;
      }>;
    }>;
    tosCallout: string;
    whisperCallout: string;
  };
  faq: {
    heading: string;
    items: Array<{
      question: string;
      answer: string;
    }>;
  };
  cta: {
    heading: string;
    line: string;
    button: string;
  };
  footer: {
    builtBy: string;
    version: string;
    feedback: string;
  };
};

const sharedRenames = [
  {
    oldName: "IMG_4021.mp4",
    newName: "2026-07-18_jellyfish-underwater-scene.mp4",
  },
  {
    oldName: "VID_20250612_183355.mp4",
    newName: "2026-07-18_gatekeeper-desert-dragon.mp4",
  },
  {
    oldName: "clip_final_v2.mp4",
    newName: "2026-07-18_pasta-with-tomato-sauce.mp4",
  },
];

const sharedCliLines = [
  "$ ai-video-cataloger process ~/Movies/IMG_4021.mp4 --json",
  '{"type":"started","timestamp":"2026-07-18T10:15:00.000Z","command":"process_single","data":{"videoPath":"/Users/.../Movies/IMG_4021.mp4","options":{"frames":3,"skipRename":false,"timeout":120,"whisper":"local","whisperModel":"base"}}}',
  '{"type":"progress","timestamp":"2026-07-18T10:15:24.000Z","step":"transcribing_audio","percentage":60}',
  '{"type":"completed","timestamp":"2026-07-18T10:16:12.000Z","data":{"video":"IMG_4021.mp4","path":"/Users/.../Movies/2026-07-18_jellyfish-underwater-scene.mp4","status":"completed"}}',
];

export const en: Dictionary = {
  locale: "en",
  metadata: {
    title: "AI Video Cataloger - AI-organized video and photo library for macOS",
    description:
      "Local-first macOS app that watches, transcribes and describes your videos and photos, recognizes people on-device, maps your footage offline and renames videos by what is inside - with local models, your own API key, or agent CLIs.",
  },
  siteBanner: {
    text: "Beta - macOS (Apple Silicon) - free download",
  },
  header: {
    nav: {
      howItWorks: "How it works",
      features: "Features",
      privacy: "Privacy",
      faq: "FAQ",
      blog: "Blog",
    },
    languageLabel: "Language",
    download: "Download",
    themeToggle: {
      light: "Switch to light mode",
      dark: "Switch to dark mode",
    },
  },
  hero: {
    badge: "Local-first AI for your video and photo library",
    title: "Find every video and photo by what's in it.",
    description:
      "AI Video Cataloger watches, transcribes and describes the videos and photos in your folders, recognizes the people in them and puts them on a map - then gives every video a name that says what is inside. All on your Mac. Cloud only if you want it.",
    primaryButton: "Download for macOS",
    subNote:
      "Free beta - macOS (Apple Silicon) - .dmg, about 180 MB - always the latest release",
    gatekeeperPrefix:
      "The app is not notarized yet: on first launch, right-click the app and choose Open. If macOS still refuses, allow it in System Settings -> Privacy & Security -> Open Anyway. Found a rough edge? ",
    gatekeeperLink: "Please report it",
    gatekeeperSuffix: ".",
    imageAlt: "AI Video Cataloger app window",
  },
  beforeAfter: {
    heading: "From camera noise to an organized library",
    subline: "Real output from the app - these are actual renames it produced:",
    renames: sharedRenames,
  },
  howItWorks: {
    heading: "How it works",
    steps: [
      {
        title: "Point it at a folder",
        description:
          "Pick folders of videos or photos. Nothing is uploaded and nothing is moved.",
      },
      {
        title: "AI watches, listens and recognizes",
        description:
          "Frames are sampled, speech is transcribed with Whisper, faces are recognized on your Mac, and your chosen AI writes the description.",
      },
      {
        title: "Named, mapped and findable",
        description:
          "Videos get content-based names, and everything lands in one library you can browse by people, places and words.",
      },
    ],
  },
  features: {
    heading: "What it does",
    subheading: "Nine things you stop doing by hand.",
    items: [
      {
        title: "Names with meaning",
        description:
          "IMG_4021.mp4 becomes 2026-07-18_jellyfish-underwater-scene.mp4. Filenames are written from what the AI actually sees and hears.",
      },
      {
        title: "Photos, RAW included",
        description:
          "JPG, PNG, HEIC and RAW (Sony ARW, DNG) get AI descriptions and tags. Previews are built next to the catalog - your photo folders are never written to.",
      },
      {
        title: "People, recognized on your Mac",
        description:
          "Face recognition runs locally (ONNX Runtime, accelerated by Core ML on Apple Silicon) and links the same person across videos and photos. Name someone once, find them everywhere.",
      },
      {
        title: "“Same person?” review",
        description:
          "When two faces look alike, the app asks instead of guessing. Answer with one key - yes, no or skip - undo with Backspace, and every answer sharpens your people view.",
      },
      {
        title: "Offline map",
        description:
          "Camera GPS, plus locations backfilled from a Google Timeline export, put your footage on a map. The basemap ships with the app - the map makes zero network requests.",
      },
      {
        title: "Encrypted Drive backup",
        description:
          "Back up your catalog and analysis to your own Google Drive, encrypted on your Mac with AES-256-GCM under a recovery key only you hold - and restore it when you need it.",
      },
      {
        title: "Bring your own AI",
        description:
          "Local models via Ollama and Whisper, your own OpenAI-compatible or Gemini key (Gemini Batch for whole drives), or the agent CLIs you already pay for: Claude Code, Codex, Cursor Agent.",
      },
      {
        title: "One library across drives",
        description:
          "Every analyzed folder feeds one library you can search by what is seen, what is said and who is in the frame - across all your drives at once.",
      },
      {
        title: "Agent-first CLI",
        description:
          "Everything the app does is scriptable: NDJSON events and stable exit codes. Built for cron jobs - and for AI agents.",
      },
    ],
  },
  privacy: {
    heading: "Private by design",
    intro:
      "Your footage and the faces in it are personal. The app is built so they can stay that way.",
    cards: [
      {
        title: "Runs on your Mac",
        description:
          "Frames, transcripts, faces, descriptions and the catalog stay on your disk. With local models, nothing ever leaves the machine.",
      },
      {
        title: "Cloud only when you say so",
        description:
          "An API or an agent CLI sees only the steps you route to it. Drive backups are encrypted on your Mac before upload - Google stores only ciphertext. Your keys live in the macOS Keychain.",
      },
      {
        title: "No telemetry",
        description:
          "No analytics, no tracking. The map loads no remote tiles, and the app checks for updates only when you ask - or after you switch that on.",
      },
    ],
  },
  cli: {
    heading: "Scriptable to the bone",
    subline:
      "The same engine ships as an agent-first CLI: NDJSON events and honest exit codes for cron jobs, scripts and AI agents. Install it from the app menu: AI Video Cataloger -> Install Command Line Tool.",
    lines: sharedCliLines,
  },
  requirements: {
    heading: "Will it run on your Mac?",
    cloudCallout: {
      title: "With cloud models it always runs",
      body: "Connect your own API key (OpenAI-compatible or Gemini) or an agent CLI and any Apple Silicon Mac is enough - the heavy lifting happens elsewhere. Everything below applies to local models only. Transcription still runs locally by default with the small Whisper models, which any M-series Mac handles.",
    },
    baseline:
      "Apple Silicon Mac (M1 or newer) - macOS - the app itself is a ~180 MB download",
    tiers: [
      {
        size: "8 GB RAM",
        badge: "minimum",
        description:
          "Enough for the smallest local models - expect the Mac to be busy while it analyzes.",
      },
      {
        size: "16 GB RAM",
        badge: "recommended",
        description:
          "Runs the mid-size 12B models - the sweet spot of quality vs. resources.",
      },
      {
        size: "32 GB+ RAM",
        badge: "headroom",
        description: "Unlocks the largest local models - up to the 17 GB 27B tier.",
      },
    ],
    warning:
      "A local model has to fit in memory next to macOS and your other apps - the system alone uses several GB of RAM.",
    memoryNote:
      "On Apple Silicon there is no separate VRAM - the GPU shares unified memory with the system, so total RAM is the number that matters.",
    diskHeading: "Disk space for models",
    diskItems: [
      {
        label: "Whisper tiny",
        size: "75 MB",
        sizeMb: 75,
      },
      {
        label: "Whisper large-v3",
        size: "3.1 GB",
        sizeMb: 3174,
      },
      {
        label: "Vision model (4B)",
        size: "~3.3 GB",
        sizeMb: 3300,
      },
      {
        label: "Vision model (12B)",
        size: "~8 GB",
        sizeMb: 8000,
      },
      {
        label: "Vision model (27B)",
        size: "~17 GB",
        sizeMb: 17408,
      },
    ],
    closing:
      "You choose what to install in the setup wizard - nothing is downloaded without asking.",
  },
  recommendations: {
    heading: "Which setup should you choose?",
    disclaimer:
      "These recommendations assume short, social-media-style clips (tens of seconds up to ~2 minutes) - that is what we benchmarked internally (July 2026). The app works on longer videos too, but we have not benchmarked them.",
    scenarios: [
      {
        heading: "A small batch - e.g. one day of footage (a few dozen clips)",
        rows: [
          {
            label: "Claude subscription",
            description:
              "Best quality: the Claude Code harness with Fable - in our internal benchmark the only setup that beat a hand-curated reference. Cost-efficient: Opus 4.8. Around 40 s per clip, so a day of footage takes minutes.",
          },
          {
            label: "ChatGPT subscription",
            description:
              "The Codex harness with gpt-5.6-luna - the best Codex quality in our benchmark and the lightest on plan limits.",
          },
          {
            label: "Fully local",
            description:
              "Depends on your Mac. 16 GB+ - gemma3:12b gives a decent draft you will want to touch up; 8 GB - gemma3:4b works, but treat the names as placeholders.",
          },
        ],
      },
      {
        heading: "A whole drive (1-2 TB)",
        rows: [
          {
            label: "Default route",
            description:
              "Your own API key (gpt-5.5) + local Whisper - about 14 s per clip (~30-40 h per TB running in the background), pennies per clip, quality close to the harnesses.",
          },
          {
            label: "Subscription harnesses",
            description:
              "Not suited to bulk processing: ~40 s per clip plus plan limits. A sensible hybrid: run the whole drive through the API, then re-run your 50-100 most important clips through the harness.",
          },
          {
            label: "Fully local",
            description:
              "16 GB+ can run gemma3:12b overnight (~60-75 h per TB), free and offline, but expect draft-quality names.",
          },
        ],
      },
    ],
    tosCallout:
      "Harness modes drive your subscription tool (Claude Code / Codex CLI) automatically. Occasional batches are normal plan usage; mass processing may conflict with your plan's terms and limits - check your provider's ToS. For large volumes, an API key is the honest route.",
    whisperCallout:
      "Independent of everything above: keep transcription local. Whisper large-v3-turbo runs on any Apple Silicon GPU at 2-4 s per clip, free and offline - there is no reason to pay for cloud transcription or upload your audio.",
  },
  faq: {
    heading: "Questions, answered",
    items: [
      {
        question: "Is my footage private?",
        answer:
          "With local models - the setup the wizard recommends - everything runs on your Mac: frames, audio, transcripts, faces and descriptions never leave your machine. If you connect an API or an agent CLI, only the steps you route there go through that provider, and Drive backups are encrypted before they leave the Mac. The app contains no telemetry at all.",
      },
      {
        question: "What do I need to run it?",
        answer:
          "An Apple Silicon Mac. On first launch the setup wizard installs whatever your choices need - for the fully local setup that means the local AI runtime (Ollama) and Whisper. ffmpeg is bundled with the app.",
      },
      {
        question: "How much disk space do local models take?",
        answer:
          "Whisper models range from about 75 MB to 3.1 GB; local vision models from about 3.3 GB to 17 GB. You choose what to install in the wizard.",
      },
      {
        question: "Does it work offline?",
        answer:
          "Yes - once the initial setup has downloaded your chosen models, the whole local pipeline runs offline. API and agent-CLI backends need network.",
      },
      {
        question: "Does it change my files?",
        answer:
          "It renames videos to the content-based name and keeps the original name in its catalog; photos are never renamed or written to. Alongside your videos it creates frames/, transcripts/ and summaries/ folders with the extracted artifacts, plus a hidden .ai-video-cataloger folder with the catalog - all deletable at any time. Supported: mp4, mov, avi, mkv and webm videos; jpg, png, heic, arw and dng photos. Nothing is uploaded, and a file goes to the Trash only when you send it there yourself.",
      },
      {
        question: "Is it really free?",
        answer:
          "The beta is free. Local analysis costs nothing; if you bring an API key, your provider bills your usage.",
      },
      {
        question: "Is it open source?",
        answer:
          "No - it is public source, not open source. The code is on GitHub under the Elastic License 2.0, a fair-source license: you can read it, build it and use it, but you may not offer it as a hosted service or bypass its license-key features.",
      },
      {
        question: "How do I get updates?",
        answer:
          "Choose Check for Updates… in the AI Video Cataloger menu. The app compares your version with the latest GitHub release and offers the new .dmg. Checking on launch stays off until you turn it on in the same menu.",
      },
      {
        question: "Why does macOS warn me on first launch?",
        answer:
          "The app is not yet notarized by Apple - that requires a paid developer account and is on our roadmap. macOS shows this warning for apps that are not notarized. Right-click the app and choose Open; if the option does not appear, go to System Settings -> Privacy & Security and click Open Anyway. You only need to do it once.",
      },
    ],
  },
  cta: {
    heading: "Ready to clean up your video and photo folders?",
    line: "Free beta. macOS today - Windows and Linux in the future.",
    button: "Download for macOS",
  },
  footer: {
    builtBy: "AI Video Cataloger - built by CodeRoad",
    version: "Beta - macOS (Apple Silicon) - public source, Elastic License 2.0",
    feedback: "Send feedback",
  },
};

export const pl: Dictionary = {
  locale: "pl",
  metadata: {
    title: "AI Video Cataloger - biblioteka filmów i zdjęć porządkowana przez AI na macOS",
    description:
      "Lokalna aplikacja na macOS, która ogląda, transkrybuje i opisuje Twoje filmy i zdjęcia, rozpoznaje ludzi bez wysyłania twarzy do chmury, umieszcza nagrania na mapie offline i nadaje filmom nazwy oparte na treści - z modelami lokalnymi, własnym kluczem API albo agentowym CLI.",
  },
  siteBanner: {
    text: "Beta - macOS (Apple Silicon) - pobierz za darmo",
  },
  header: {
    nav: {
      howItWorks: "Jak to działa",
      features: "Funkcje",
      privacy: "Prywatność",
      faq: "FAQ",
      blog: "Blog",
    },
    languageLabel: "Język",
    download: "Pobierz",
    themeToggle: {
      light: "Przełącz na jasny motyw",
      dark: "Przełącz na ciemny motyw",
    },
  },
  hero: {
    badge: "Lokalna AI dla Twojej biblioteki filmów i zdjęć",
    title: "Znajdź każdy film i każde zdjęcie po tym, co na nich widać.",
    description:
      "AI Video Cataloger ogląda, transkrybuje i opisuje filmy oraz zdjęcia w Twoich folderach, rozpoznaje na nich ludzi i umieszcza je na mapie - a każdemu filmowi nadaje nazwę, która mówi, co jest w środku. Wszystko na Twoim Macu. Chmura - tylko jeśli sam chcesz.",
    primaryButton: "Pobierz na macOS",
    subNote:
      "Darmowa beta - macOS (Apple Silicon) - .dmg, ok. 180 MB - zawsze najnowsze wydanie",
    gatekeeperPrefix:
      "Aplikacja nie jest jeszcze notaryzowana: przy pierwszym uruchomieniu kliknij prawym przyciskiem i wybierz Otwórz. Jeśli macOS dalej odmawia, zezwól w Ustawienia systemowe -> Prywatność i ochrona -> Otwórz mimo to. Trafiłeś na niedoróbkę? ",
    gatekeeperLink: "Daj nam znać",
    gatekeeperSuffix: ".",
    imageAlt: "Okno aplikacji AI Video Cataloger",
  },
  beforeAfter: {
    heading: "Z chaosu z kamery do uporządkowanej biblioteki",
    subline:
      "Prawdziwe wyniki działania aplikacji - dokładnie takie zmiany nazw wykonała:",
    renames: sharedRenames,
  },
  howItWorks: {
    heading: "Jak to działa",
    steps: [
      {
        title: "Wskaż folder",
        description:
          "Wybierz foldery z filmami albo zdjęciami. Nic nie jest wysyłane ani przenoszone.",
      },
      {
        title: "AI ogląda, słucha i rozpoznaje",
        description:
          "Aplikacja próbkuje klatki, transkrybuje mowę Whisperem, rozpoznaje twarze na Twoim Macu, a wybrana AI pisze opis.",
      },
      {
        title: "Nazwane, na mapie, do odnalezienia",
        description:
          "Filmy dostają nazwy oparte na treści, a wszystko trafia do jednej biblioteki, którą przeglądasz po ludziach, miejscach i słowach.",
      },
    ],
  },
  features: {
    heading: "Co potrafi",
    subheading: "Dziewięć rzeczy, których nie robisz już ręcznie.",
    items: [
      {
        title: "Nazwy z sensem",
        description:
          "IMG_4021.mp4 staje się 2026-07-18_jellyfish-underwater-scene.mp4. Nazwy plików powstają z tego, co AI naprawdę widzi i słyszy.",
      },
      {
        title: "Zdjęcia, także RAW",
        description:
          "JPG, PNG, HEIC i RAW (Sony ARW, DNG) dostają opisy i tagi od AI. Podglądy powstają obok katalogu - w folderach ze zdjęciami aplikacja niczego nie zapisuje.",
      },
      {
        title: "Ludzie rozpoznawani na Twoim Macu",
        description:
          "Rozpoznawanie twarzy działa lokalnie (ONNX Runtime z akceleracją Core ML na Apple Silicon) i łączy tę samą osobę na filmach i zdjęciach. Podpisz kogoś raz - znajdziesz go wszędzie.",
      },
      {
        title: "„Ta sama osoba?”",
        description:
          "Gdy dwie twarze są do siebie podobne, aplikacja pyta, zamiast zgadywać. Odpowiadasz jednym klawiszem - tak, nie albo pomiń - cofasz Backspace'em, a każda odpowiedź porządkuje widok osób.",
      },
      {
        title: "Mapa offline",
        description:
          "GPS z aparatu oraz lokalizacje uzupełnione z eksportu Osi czasu Google umieszczają Twoje nagrania na mapie. Podkład mapy jest wbudowany w aplikację - mapa nie wysyła do sieci ani jednego zapytania.",
      },
      {
        title: "Szyfrowana kopia na Dysku Google",
        description:
          "Katalog i wyniki analizy trafiają na Twój Dysk Google zaszyfrowane już na Macu (AES-256-GCM) kluczem odzyskiwania, który masz tylko Ty. Przywrócisz je, kiedy będą potrzebne.",
      },
      {
        title: "Twoja własna AI",
        description:
          "Modele lokalne przez Ollamę i Whispera, własny klucz do API zgodnego z OpenAI albo do Gemini (Gemini Batch na całe dyski) lub agentowe CLI, za które już płacisz: Claude Code, Codex, Cursor Agent.",
      },
      {
        title: "Jedna biblioteka na wszystkie dyski",
        description:
          "Każdy przeanalizowany folder trafia do jednej biblioteki, którą przeszukasz po tym, co widać, co pada w rozmowie i kto jest w kadrze - na wszystkich dyskach naraz.",
      },
      {
        title: "CLI dla agentów",
        description:
          "Wszystko, co robi aplikacja, da się oskryptować: zdarzenia NDJSON i stabilne kody wyjścia. Gotowe pod crona - i pod agentów AI.",
      },
    ],
  },
  privacy: {
    heading: "Prywatność w standardzie",
    intro:
      "Twoje nagrania i twarze na nich to prywatna sprawa. Aplikacja jest zbudowana tak, żeby taką pozostały.",
    cards: [
      {
        title: "Działa na Twoim Macu",
        description:
          "Klatki, transkrypcje, twarze, opisy i katalog zostają na Twoim dysku. Z modelami lokalnymi nic nigdy nie opuszcza komputera.",
      },
      {
        title: "Chmura tylko na Twoje życzenie",
        description:
          "API albo agentowe CLI widzą tylko te kroki, które sam im wskażesz. Kopia na Dysku Google jest szyfrowana na Macu przed wysłaniem - Google przechowuje wyłącznie szyfrogram. Klucze leżą w pęku kluczy macOS.",
      },
      {
        title: "Zero telemetrii",
        description:
          "Bez analityki i śledzenia. Mapa nie pobiera kafelków z sieci, a aplikacja sprawdza aktualizacje tylko wtedy, gdy o to poprosisz - albo gdy sam to włączysz.",
      },
    ],
  },
  cli: {
    heading: "Skryptowalny do szpiku kości",
    subline:
      "Ten sam silnik działa jako CLI projektowane z myślą o agentach: zdarzenia NDJSON i uczciwe kody wyjścia dla crona, skryptów i agentów AI. Zainstalujesz je z menu aplikacji: AI Video Cataloger -> Install Command Line Tool.",
    lines: sharedCliLines,
  },
  requirements: {
    heading: "Czy to ruszy na Twoim Macu?",
    cloudCallout: {
      title: "Z modelami chmurowymi zadziała zawsze",
      body: "Podłącz własny klucz API (zgodny z OpenAI albo Gemini) lub agentowe CLI, a wystarczy dowolny Mac z Apple Silicon - ciężka robota dzieje się gdzie indziej. Wszystko poniżej dotyczy wyłącznie modeli lokalnych. Transkrypcja nadal działa domyślnie lokalnie na małych modelach Whispera, z którymi poradzi sobie każdy Mac z serii M.",
    },
    baseline:
      "Mac z Apple Silicon (M1 lub nowszy) - macOS - sama aplikacja to pobranie ok. 180 MB",
    tiers: [
      {
        size: "8 GB RAM",
        badge: "minimum",
        description:
          "Wystarczy dla najmniejszych modeli lokalnych - podczas analizy Mac będzie wyraźnie zajęty.",
      },
      {
        size: "16 GB RAM",
        badge: "zalecane",
        description:
          "Uruchamia średnie modele 12B - najlepszy stosunek jakości do zasobów.",
      },
      {
        size: "32 GB+ RAM",
        badge: "zapas",
        description:
          "Odblokowuje największe modele lokalne - aż po 17-gigabajtowy wariant 27B.",
      },
    ],
    warning:
      "Model lokalny musi zmieścić się w pamięci obok macOS i Twoich pozostałych aplikacji - sam system zajmuje kilka GB RAM-u.",
    memoryNote:
      "W Apple Silicon nie ma osobnego VRAM-u - GPU dzieli pamięć zunifikowaną z systemem, więc liczy się łączny RAM.",
    diskHeading: "Miejsce na dysku na modele",
    diskItems: [
      {
        label: "Whisper tiny",
        size: "75 MB",
        sizeMb: 75,
      },
      {
        label: "Whisper large-v3",
        size: "3,1 GB",
        sizeMb: 3174,
      },
      {
        label: "Model wizyjny (4B)",
        size: "ok. 3,3 GB",
        sizeMb: 3300,
      },
      {
        label: "Model wizyjny (12B)",
        size: "ok. 8 GB",
        sizeMb: 8000,
      },
      {
        label: "Model wizyjny (27B)",
        size: "ok. 17 GB",
        sizeMb: 17408,
      },
    ],
    closing:
      "O tym, co zainstalować, decydujesz w kreatorze - nic nie pobiera się bez pytania.",
  },
  recommendations: {
    heading: "Którą konfigurację wybrać?",
    disclaimer:
      "Rekomendacje zakładają krótkie klipy w stylu social media (kilkadziesiąt sekund do ~2 minut) - takie testowaliśmy w wewnętrznym benchmarku (lipiec 2026). Aplikacja działa też na dłuższych nagraniach, ale ich nie benchmarkowaliśmy.",
    scenarios: [
      {
        heading: "Mały zrzut - np. nagrania z jednego dnia (kilkadziesiąt klipów)",
        rows: [
          {
            label: "Subskrypcja Claude",
            description:
              "Najlepsza jakość: harness Claude Code z Fable - w naszym wewnętrznym benchmarku jako jedyny pobił ręcznie przygotowaną referencję. Oszczędnie: Opus 4.8. Około 40 s na klip, więc zrzut z całego dnia zajmuje minuty.",
          },
          {
            label: "Subskrypcja ChatGPT",
            description:
              "Harness Codex z gpt-5.6-luna - najlepsza jakość spośród modeli Codexa w naszym benchmarku i najlżejsza dla limitów planu.",
          },
          {
            label: "W pełni lokalnie",
            description:
              "Zależy od Maca. 16 GB+ - gemma3:12b daje przyzwoity szkic do ręcznej korekty; 8 GB - gemma3:4b zadziała, ale nazwy traktuj jako robocze.",
          },
        ],
      },
      {
        heading: "Cały dysk (1-2 TB)",
        rows: [
          {
            label: "Domyślna droga",
            description:
              "Własny klucz API (gpt-5.5) + lokalny Whisper - ok. 14 s na klip (~30-40 h na terabajt w tle), groszowe koszty, jakość o włos od harnessów.",
          },
          {
            label: "Harnessy subskrypcyjne",
            description:
              "Nie nadają się do masówki: ~40 s na klip plus limity planu. Sensowna hybryda: cały dysk przez API, a potem 50-100 najważniejszych klipów jeszcze raz przez harness.",
          },
          {
            label: "W pełni lokalnie",
            description:
              "16 GB+ udźwignie gemma3:12b nockami (~60-75 h na terabajt), za darmo i offline, ale nazwy będą szkicowe.",
          },
        ],
      },
    ],
    tosCallout:
      "Tryby harness sterują Twoim narzędziem subskrypcyjnym (Claude Code / Codex CLI) automatycznie. Okazjonalne partie to normalne użycie planu, ale masowe przetwarzanie może być niezgodne z warunkami i limitami subskrypcji - sprawdź ToS dostawcy. Do dużych wolumenów uczciwą drogą jest klucz API.",
    whisperCallout:
      "Niezależnie od wszystkiego powyżej: transkrypcję rób lokalnie. Whisper large-v3-turbo działa na GPU każdego Apple Silicon w 2-4 s na klip, za darmo i offline - nie ma po co płacić za transkrypcję w chmurze ani wysyłać audio.",
  },
  faq: {
    heading: "Pytania i odpowiedzi",
    items: [
      {
        question: "Czy moje nagrania są prywatne?",
        answer:
          "Z modelami lokalnymi - konfiguracją, którą poleca kreator - wszystko dzieje się na Twoim Macu: klatki, audio, transkrypcje, twarze i opisy nie opuszczają komputera. Jeśli podłączysz API albo agentowe CLI, przez dostawcę przechodzą tylko wskazane przez Ciebie kroki, a kopia na Dysku Google jest szyfrowana, zanim opuści Maca. Aplikacja nie zawiera żadnej telemetrii.",
      },
      {
        question: "Czego potrzebuję, żeby to uruchomić?",
        answer:
          "Maca z Apple Silicon. Przy pierwszym uruchomieniu kreator instaluje to, czego wymagają Twoje wybory - przy w pełni lokalnej konfiguracji to lokalne środowisko AI (Ollama) i Whisper. ffmpeg jest dołączony do aplikacji.",
      },
      {
        question: "Ile miejsca zajmują modele lokalne?",
        answer:
          "Modele Whispera to od ok. 75 MB do 3,1 GB; lokalne modele wizyjne od ok. 3,3 GB do 17 GB. W kreatorze wybierasz, co zainstalować.",
      },
      {
        question: "Czy działa offline?",
        answer:
          "Tak - gdy kreator pobierze wybrane modele, cały lokalny proces działa offline. Backendy API i agentowe CLI wymagają sieci.",
      },
      {
        question: "Czy zmienia moje pliki?",
        answer:
          "Zmienia nazwy filmów na oparte na treści, a oryginalną nazwę zachowuje w katalogu; zdjęć nie przemianowuje i niczego w nich nie zapisuje. Obok filmów tworzy foldery frames/, transcripts/ i summaries/ z artefaktami oraz ukryty folder .ai-video-cataloger z katalogiem - wszystko można w każdej chwili usunąć. Obsługiwane formaty: filmy mp4, mov, avi, mkv i webm; zdjęcia jpg, png, heic, arw i dng. Nic nie jest wysyłane, a plik trafia do Kosza tylko wtedy, gdy sam go tam przeniesiesz.",
      },
      {
        question: "Czy to naprawdę darmowe?",
        answer:
          "Beta jest darmowa. Analiza lokalna nic nie kosztuje; jeśli podasz klucz API, za zużycie rozlicza Cię Twój dostawca.",
      },
      {
        question: "Czy to open source?",
        answer:
          "Nie - to public source, a nie open source. Kod jest na GitHubie na licencji Elastic License 2.0, czyli licencji typu fair source: możesz go czytać, budować i używać, ale nie wolno oferować go jako usługi hostowanej ani obchodzić funkcji odblokowywanych kluczem licencyjnym.",
      },
      {
        question: "Jak dostać aktualizację?",
        answer:
          "Wybierz Check for Updates… w menu AI Video Cataloger. Aplikacja porówna Twoją wersję z najnowszym wydaniem na GitHubie i zaproponuje pobranie nowego .dmg. Sprawdzanie przy starcie jest wyłączone, dopóki sam go nie włączysz w tym samym menu.",
      },
      {
        question: "Dlaczego macOS ostrzega przy pierwszym uruchomieniu?",
        answer:
          "Aplikacja nie jest jeszcze notaryzowana przez Apple - wymaga to płatnego konta deweloperskiego i jest w planach. macOS pokazuje takie ostrzeżenie przy aplikacjach bez notaryzacji. Kliknij prawym przyciskiem i wybierz Otwórz; jeśli opcja się nie pojawi, wejdź w Ustawienia systemowe -> Prywatność i ochrona i kliknij Otwórz mimo to. Wystarczy raz.",
      },
    ],
  },
  cta: {
    heading: "Czas uporządkować foldery z filmami i zdjęciami?",
    line: "Darmowa beta. Obecnie macOS - Windows i Linux w przyszłości.",
    button: "Pobierz na macOS",
  },
  footer: {
    builtBy: "AI Video Cataloger - tworzone przez CodeRoad",
    version: "Beta - macOS (Apple Silicon) - public source, Elastic License 2.0",
    feedback: "Zgłoś uwagi",
  },
};

export function getDict(locale: Locale): Dictionary {
  return locale === "pl" ? pl : en;
}
