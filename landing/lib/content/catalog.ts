import type { Locale } from "@/lib/i18n";

export type Text = { en: string; pl: string };
export type Frame = "canyon" | "city" | "coast" | "forest" | "jellyfish" | "lake" | "stars" | "sunset"
  | "ferry" | "crossing" | "deck" | "vernazza" | "on-board" | "evening" | "pier" | "blue-hour";


export type Item = {
  id: string;
  frame: Frame;
  media: "video" | "photo";
  source: string;
  slug?: string;
  date: string;
  duration?: string;
  description: Text;
  tags: Text;
  transcript?: Text;
};

export function tr(text: Text, locale: Locale): string {
  return text[locale];
}

export function finalName(item: Item): string {
  if (!item.slug) return item.source;
  const extension = item.source.split(".").pop() ?? "";
  return `${item.date}_${item.slug}.${extension.toLowerCase()}`;
}

export function format(item: Item): string {
  return (item.source.split(".").pop() ?? "").toUpperCase();
}

const originals: readonly Item[] = [
  {
    id: "jellyfish",
    frame: "jellyfish",
    media: "video",
    source: "IMG_4021.mp4",
    slug: "jellyfish-underwater-scene",
    date: "2026-07-12",
    duration: "00:18",
    description: {
      en: "An orange jellyfish drifts through deep blue water, long tentacles trailing below it.",
      pl: "Pomarańczowa meduza dryfuje w ciemnoniebieskiej wodzie, a pod nią ciągną się długie czułki.",
    },
    tags: { en: "jellyfish · underwater · blue", pl: "meduza · pod wodą · błękit" },
  },
  {
    id: "lake",
    frame: "lake",
    media: "video",
    source: "DSC_0139.mov",
    slug: "alpine-lake-cabin",
    date: "2026-07-14",
    duration: "01:42",
    description: {
      en: "A wooden boathouse on a green alpine lake, with misty peaks behind it.",
      pl: "Drewniana szopa na łodzie nad zielonym górskim jeziorem, w tle szczyty we mgle.",
    },
    tags: { en: "lake · boathouse · mountains", pl: "jezioro · szopa na łodzie · góry" },
    transcript: {
      en: "Let’s take the boat out before the clouds come down.",
      pl: "Weźmy łódkę, zanim chmury zejdą niżej.",
    },
  },
  {
    id: "canyon",
    frame: "canyon",
    media: "video",
    source: "IMG_5620.mp4",
    slug: "road-through-red-canyon",
    date: "2026-07-21",
    duration: "00:36",
    description: {
      en: "An empty road runs through red rock toward a lone peak.",
      pl: "Pusta droga biegnie przez czerwone skały w stronę samotnego szczytu.",
    },
    tags: { en: "road · canyon · red rock", pl: "droga · kanion · czerwone skały" },
    transcript: {
      en: "Fill the tank in the next town, there’s nothing out here for hours.",
      pl: "Zatankujmy w następnym miasteczku, dalej przez parę godzin nic nie ma.",
    },
  },
  {
    id: "city",
    frame: "city",
    media: "video",
    source: "VID_0273.mov",
    slug: "downtown-rush-hour",
    date: "2026-07-19",
    duration: "02:05",
    description: {
      en: "Buses and cars move along a downtown street between tall towers.",
      pl: "Autobusy i samochody jadą ulicą w centrum, między wysokimi biurowcami.",
    },
    tags: { en: "city · traffic · bus", pl: "miasto · ruch uliczny · autobus" },
    transcript: {
      en: "Our bus leaves at six, so we still have an hour.",
      pl: "Nasz autobus odjeżdża o szóstej, więc mamy jeszcze godzinę.",
    },
  },
  {
    id: "forest",
    frame: "forest",
    media: "video",
    source: "DSC_9532.mp4",
    slug: "river-in-pine-forest",
    date: "2026-07-15",
    duration: "00:54",
    description: {
      en: "A calm river winds between pine trees, with mist on the mountains above.",
      pl: "Spokojna rzeka wije się między sosnami, nad nią góry we mgle.",
    },
    tags: { en: "river · forest · mist", pl: "rzeka · las · mgła" },
    transcript: {
      en: "Listen, you can hear the river all the way from the bridge.",
      pl: "Posłuchaj, rzekę słychać aż z mostu.",
    },
  },
  {
    id: "sunset",
    frame: "sunset",
    media: "video",
    source: "IMG_3107.mov",
    slug: "sunset-over-ridges",
    date: "2026-07-16",
    duration: "00:27",
    description: {
      en: "The sun sets behind layered mountain ridges in warm haze.",
      pl: "Słońce zachodzi za kolejnymi grzbietami gór w ciepłej mgiełce.",
    },
    tags: { en: "sunset · ridges · haze", pl: "zachód słońca · grzbiety · mgiełka" },
  },
  {
    id: "coast",
    frame: "coast",
    media: "video",
    source: "VID_4820.mp4",
    slug: "cliffside-village-by-sea",
    date: "2026-07-23",
    duration: "01:10",
    description: {
      en: "A colourful village stacked on a cliff above a small harbour, with swimmers in the sea.",
      pl: "Kolorowe miasteczko na klifie nad małym portem, w morzu pływają ludzie.",
    },
    tags: { en: "village · harbour · sea", pl: "miasteczko · port · morze" },
    transcript: {
      en: "Meet at the harbour at noon, by the yellow house.",
      pl: "Spotkajmy się w południe w porcie, przy żółtym domu.",
    },
  },
  {
    id: "stars",
    frame: "stars",
    media: "video",
    source: "DSC_0891.mov",
    slug: "stars-above-mountains",
    date: "2026-07-17",
    duration: "00:49",
    description: {
      en: "The Milky Way over snowy peaks, with a shooting star crossing the frame.",
      pl: "Droga Mleczna nad ośnieżonymi szczytami i spadająca gwiazda w kadrze.",
    },
    tags: { en: "night sky · stars · snow", pl: "nocne niebo · gwiazdy · śnieg" },
    transcript: {
      en: "Thirty-second exposure, nobody touch the tripod.",
      pl: "Naświetlanie trzydzieści sekund, nikt nie dotyka statywu.",
    },
  },
  {
    id: "lake-raw",
    frame: "lake",
    media: "photo",
    source: "DSC_0186.ARW",
    date: "2026-07-14",
    description: {
      en: "A boathouse on still green water below misty mountains.",
      pl: "Szopa na łodzie nad spokojną zieloną wodą, pod górami we mgle.",
    },
    tags: { en: "lake · cabin · mountains", pl: "jezioro · chata · góry" },
  },
  {
    id: "coast-raw",
    frame: "coast",
    media: "photo",
    source: "DSC_0418.DNG",
    date: "2026-07-23",
    description: {
      en: "Houses in bright colours climb the cliffs above the harbour.",
      pl: "Kolorowe domy wspinają się po klifach nad portem.",
    },
    tags: { en: "village · cliffs · harbour", pl: "miasteczko · klify · port" },
  },
  {
    id: "forest-heic",
    frame: "forest",
    media: "photo",
    source: "IMG_6128.HEIC",
    date: "2026-07-15",
    description: {
      en: "A river bend framed by pines, clouds low over the hills.",
      pl: "Zakole rzeki między sosnami, nisko nad wzgórzami chmury.",
    },
    tags: { en: "river · pines · clouds", pl: "rzeka · sosny · chmury" },
  },
];

export const videos = originals.filter((entry) => entry.media === "video");

export const catalog: readonly Item[] = [
  ...originals,
  {
    id: "ferry",
    frame: "ferry",
    media: "video",
    source: "VID_4821.mp4",
    slug: "ferry-below-the-village",
    duration: "00:34",
    date: "2026-07-23",
    description: { en: "A white ferry passes the village of Manarola.", pl: "Biały prom mija domy na klifie w Manaroli." },
    tags: { en: "ferry · Manarola · sea", pl: "prom · Manarola · morze" },
    transcript: { en: "Look, that’s our ferry!", pl: "Patrz, to nasz prom!" },
  },
  {
    id: "crossing",
    frame: "crossing",
    source: "DSC_0426.ARW",
    media: "photo",
    date: "2026-07-23",
    description: { en: "A ferry rounds the headland, leaving a white wake.", pl: "Prom opływa cypel, zostawiając za sobą biały ślad." },
    tags: { en: "ferry · coast · wake", pl: "prom · wybrzeże · kilwater" },
  },
  {
    id: "deck",
    frame: "deck",
    source: "IMG_6129.mov",
    slug: "wake-from-the-upper-deck",
    media: "video",
    date: "2026-07-23",
    duration: "00:19",
    description: { en: "An orange life ring on the railing above the wake.", pl: "Pomarańczowe koło ratunkowe przy relingu. Za rufą widać kilwater." },
    tags: { en: "deck · sea · wake", pl: "pokład · morze · kilwater" },
    transcript: { en: "What time is the last ferry back?", pl: "O której mamy ostatni prom powrotny?" },
  },
  {
    id: "vernazza",
    frame: "vernazza",
    source: "DSC_0465.DNG",
    media: "photo",
    date: "2026-07-23",
    description: { en: "Fishing boats in the harbour at dusk.", pl: "Łodzie rybackie w porcie o zmierzchu." },
    tags: { en: "Vernazza · harbour · evening", pl: "Vernazza · port · wieczór" },
  },
  {
    id: "on-board",
    frame: "on-board",
    source: "IMG_6130.HEIC",
    media: "photo",
    date: "2026-07-23",
    description: { en: "A traveller in a striped shirt on the upper deck.", pl: "Podróżniczka w pasiastej koszulce na górnym pokładzie." },
    tags: { en: "portrait · deck", pl: "portret · pokład" },
  },
  {
    id: "evening",
    frame: "evening",
    source: "VID_4835.mp4",
    media: "video",
    duration: "00:12",
    slug: "laughter-in-the-harbour",
    date: "2026-07-23",
    description: { en: "A woman laughing in the evening sun.", pl: "Roześmiana kobieta w świetle zachodzącego słońca." },
    tags: { en: "portrait · evening · harbour", pl: "portret · wieczór · port" },
  },
  {
    id: "pier",
    frame: "pier",
    source: "DSC_0467.ARW",
    media: "photo",
    date: "2026-07-23",
    description: { en: "A man in a linen shirt under a red parasol.", pl: "Mężczyzna w lnianej koszuli pod czerwonym parasolem." },
    tags: { en: "portrait · harbour", pl: "portret · port" },
  },
  {
    id: "blue-hour",
    frame: "blue-hour",
    source: "IMG_6153.mov",
    media: "video",
    slug: "portrait-at-blue-hour",
    duration: "00:28",
    date: "2026-07-23",
    description: { en: "A man with the lights of the coast behind him.", pl: "Mężczyzna na tle świateł wybrzeża." },
    tags: { en: "portrait · dusk", pl: "portret · zmierzch" },
  },
];

export function item(id: string): Item {
  const found = catalog.find((entry) => entry.id === id);
  if (!found) throw new Error(`Unknown catalog item ${id}`);
  return found;
}
